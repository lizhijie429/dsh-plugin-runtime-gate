/** Bounded child-process helper with process-tree shutdown (Windows taskkill, POSIX groups). */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

function appendTail(current, chunk, maxBytes) {
  const next = current + chunk
  if (Buffer.byteLength(next, 'utf8') <= maxBytes) return { text: next, truncated: false }
  const buffer = Buffer.from(next, 'utf8')
  return { text: buffer.subarray(buffer.length - maxBytes).toString('utf8'), truncated: true }
}

/** Kill a child and its descendants. */
export function killTree(child, { signal = 'SIGTERM' } = {}) {
  if (child === null || child === undefined || child.pid === undefined) return
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      killer.once('error', () => { try { child.kill('SIGKILL') } catch {} })
    } catch {
      try { child.kill('SIGKILL') } catch {}
    }
  } else {
    try { process.kill(-child.pid, signal) } catch { try { child.kill(signal) } catch {} }
  }
}

/**
 * Run a command without a shell and capture bounded output.
 * @param {string} command
 * @param {string[]} args
 * @param {{cwd?:string,env?:Record<string,string>,timeoutMs?:number,killAfterMs?:number,maxOutputBytes?:number}} [options]
 */
export function runProcess(command, args, options = {}) {
  const { cwd, env = process.env, timeoutMs = 120000, killAfterMs = 2000, maxOutputBytes = 256 * 1024 } = options
  return new Promise(resolve => {
    const startedAt = Date.now()
    let child
    try {
      child = spawn(command, args, { cwd, env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], windowsVerbatimArguments: options.windowsVerbatimArguments === true })
      if (typeof options.onChild === 'function') { try { options.onChild(child) } catch {} }
    } catch (error) {
      resolve({ ok: false, code: null, signal: null, timedOut: false, durationMs: Date.now() - startedAt, stdout: '', stderr: '', truncated: false, error: error instanceof Error ? error.message : String(error) })
      return
    }
    let stdout = ''
    let stderr = ''
    let truncated = false
    let outputBytes = 0
    let timedOut = false
    let settled = false
    let forceTimer
    child.stdout.on('data', chunk => {
      outputBytes += chunk.length
      const a = appendTail(stdout, chunk.toString('utf8'), maxOutputBytes)
      stdout = a.text; if (a.truncated) truncated = true
    })
    child.stderr.on('data', chunk => {
      outputBytes += chunk.length
      const b = appendTail(stderr, chunk.toString('utf8'), maxOutputBytes)
      stderr = b.text; if (b.truncated) truncated = true
    })
    const finish = (code, signal, error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (forceTimer !== undefined) clearTimeout(forceTimer)
      resolve({ ok: code === 0 && !timedOut && error === undefined, code, signal, timedOut, durationMs: Date.now() - startedAt, stdout, stderr, truncated, outputBytes, error })
    }
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child, { signal: 'SIGTERM' })
      forceTimer = setTimeout(() => { killTree(child, { signal: 'SIGKILL' }); setTimeout(() => finish(child.exitCode, child.signalCode), 1000).unref?.() }, killAfterMs)
      forceTimer.unref?.()
    }, timeoutMs)
    timer.unref?.()
    child.once('error', error => finish(null, null, error instanceof Error ? error.message : String(error)))
    child.once('close', (code, signal) => finish(code, signal))
  })
}

/** Find an executable on PATH (checking PATHEXT on Windows). */
export function findExecutableOnPath(names, env = process.env) {
  const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? ''
  const delimiter = process.platform === 'win32' ? ';' : ':'
  const extensions = process.platform === 'win32'
    ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : ['']
  for (const directory of pathValue.split(delimiter).filter(Boolean)) {
    for (const name of names) {
      const hasExtension = path.extname(name) !== ''
      const candidates = hasExtension ? [name] : extensions.map(ext => name + ext.toLowerCase())
      for (const candidate of candidates) {
        const full = path.join(directory, candidate)
        try {
          if (fs.statSync(full).isFile()) return full
        } catch {
          /* keep looking */
        }
      }
    }
  }
  return undefined
}

/** Collapse control characters and cap a diagnostic string for receipts/logs. */
export function sanitizeText(value, maxLength = 600) {
  const text = String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim()
  return text.length > maxLength ? text.slice(0, maxLength - 1) + '…' : text
}

function escapeRegExp(value) {
  let out = ''
  for (const ch of String(value)) out += '\\/.*+?^$()[]{}|'.includes(ch) ? '\\' + ch : ch
  return out
}

/**
 * Redact local absolute path spellings from diagnostics and receipts. Keeps
 * URLs intact and replaces drive-rooted, UNC or POSIX absolute paths.
 *
 * roots are concrete paths known to the caller (temp root, workspace, home,
 * plugin dir, ...). Replacing them first keeps a path suffix after a space or
 * parenthesis from leaking when prose grammar cannot know where a path ends.
 * @param {unknown} value
 * @param {string[]} [roots]
 * @returns {string}
 */
export function redactDiagnosticPaths(value, roots = []) {
  let text = String(value ?? '')
  const concrete = [...new Set((Array.isArray(roots) ? roots : []).filter(root => typeof root === 'string' && root.length > 1))]
    .sort((a, b) => b.length - a.length)
  for (const root of concrete) {
    for (const spelling of new Set([root, root.replace(/\\/g, '/')])) {
      // Consume any path suffix after the known root up to a hard delimiter.
      const pattern = new RegExp(escapeRegExp(spelling) + '[^\\x22\\x27\\x60<>|\\r\\n]*', 'g')
      text = text.replace(pattern, '<path>')
    }
  }
  // Drive-rooted paths after a boundary (so https:// is not treated as s:/).
  // Spaces and parentheses are valid Windows path characters; quotes, angle
  // brackets, pipes and newlines are safe hard delimiters.
  text = text.replace(/(^|[^A-Za-z0-9])[A-Za-z]:[\\/][^\x22\x27\x60<>|\r\n]*/g, '$1<path>')
  // UNC / device paths.
  text = text.replace(/\\\\[^\x22\x27\x60<>|\r\n]+/g, '<path>')
  // POSIX absolute paths, preserving https:// and file:/// style URLs. A space
  // inside a path is consumed only when the remaining token still looks like a
  // path continuation (separator, or a filename extension before a delimiter),
  // so "open /tmp/a/file.txt failed" keeps the trailing prose.
  text = text.replace(/(^|[\s\x22\x27(:=,;])\/(?!\/)(?:[^\s\x22\x27\x60<>|\r\n]|\s+(?=[^\s\x22\x27\x60<>|\r\n]*(?:[\\/]|\.[A-Za-z0-9]{1,12}(?=$|[\s\x22\x27\x60<>|\r\n,;:)\]]))))+/g, '$1<path>')
  return text
}

/** Strip likely secrets from diagnostic excerpts (names only, never environment values). */
export function sanitizeDiagnostic(value, maxLength = 600, roots = []) {
  let text = sanitizeText(value, maxLength * 2)
  text = text.replace(/(?:sk-|ghp_|gho_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{8,}/g, '[redacted]')
  text = text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[redacted]@')
  text = redactDiagnosticPaths(text, roots)
  return sanitizeText(text, maxLength)
}

const NETWORK_DIAGNOSTIC_CODES = new Set([
  'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED',
  'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE', 'ESOCKETTIMEDOUT',
])

/** Extract the most useful machine-readable error code from mixed process output. */
export function extractDiagnosticCode(value) {
  const text = String(value ?? '')
  const patterns = [
    /\[(ERR(?:_PNPM)?_[A-Z0-9_]+)\]/i,
    /\b(ERR_PNPM_[A-Z0-9_]+)\b/i,
    /\b(ERR_[A-Z0-9_]+)\b/i,
    /\b(IgnoredBuildsError)\b/,
    /\b(ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|EPIPE|ESOCKETTIMEDOUT)\b/i,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(text)
    if (match === null) continue
    return match[1].startsWith('ERR_') ? match[1].toUpperCase() : match[1]
  }
  return null
}

/** Whether a diagnostic code represents a network/timeout condition, not a package verdict. */
export function isNetworkDiagnosticCode(code) {
  return typeof code === 'string' && (NETWORK_DIAGNOSTIC_CODES.has(code.toUpperCase()) || /^ERR_PNPM_(?:META_FETCH|FETCH_TIMEOUT|NETWORK|NO_OFFLINE)/i.test(code))
}

/** Find a DSH `diagnostics: <file>` pointer without depending on shell quoting. */
export function findDiagnosticPointer(value) {
  const text = String(value ?? '')
  const match = /(?:^|\s)diagnostics:\s*(?:"([^"]+)"|'([^']+)'|([^\r\n]+))/i.exec(text)
  if (match === null) return null
  const candidate = (match[1] ?? match[2] ?? match[3] ?? '').trim().replace(/["']$/, '')
  return candidate === '' ? null : candidate
}

/** Read a bounded tail of a diagnostic file only when it is inside an allowed root. */
export function readContainedTextFile(filePath, allowedRoots = [], maxBytes = 8192) {
  if (typeof filePath !== 'string' || filePath.trim() === '') return null
  let realFile
  try { realFile = fs.realpathSync(path.resolve(filePath)) } catch { return null }
  for (const root of Array.isArray(allowedRoots) ? allowedRoots : []) {
    if (typeof root !== 'string' || root.length < 2) continue
    let realRoot
    try { realRoot = fs.realpathSync(path.resolve(root)) } catch { continue }
    const relative = path.relative(realRoot, realFile)
    if (relative === '' || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue
    try {
      const stat = fs.statSync(realFile)
      if (!stat.isFile()) return null
      const length = Math.min(stat.size, Math.max(0, maxBytes))
      const start = Math.max(0, stat.size - length)
      const fd = fs.openSync(realFile, 'r')
      try {
        const buffer = Buffer.alloc(length)
        const read = fs.readSync(fd, buffer, 0, length, start)
        return buffer.subarray(0, read).toString('utf8')
      } finally {
        fs.closeSync(fd)
      }
    } catch {
      return null
    }
  }
  return null
}

function diagnosticExcerpt(value, maxLength, roots) {
  const lines = String(value ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const informative = lines.filter(line => !/^Command failed with exit code/i.test(line)
    && !/^dsh: initialized profile/i.test(line)
    && !/^dsh: plugin command failed; diagnostics:/i.test(line))
  if (informative.length === 0) return ''
  const errorIndex = informative.findIndex(line => extractDiagnosticCode(line) !== null)
  const selected = errorIndex >= 0 ? informative.slice(errorIndex, errorIndex + 3) : informative.slice(-3)
  return sanitizeDiagnostic(selected.join(' | '), maxLength, roots)
}

/**
 * Build a structured, sanitized diagnostic summary from captured child output and
 * an optional DSH diagnostics log file. Never returns absolute paths or secrets.
 */
export function summarizeProcessDiagnostics({ stdout = '', stderr = '', error, timedOut = false, timeoutMs, extraText = '', roots = [], maxLength = 420 } = {}) {
  const sources = [
    { name: 'stdout', text: String(stdout ?? '') },
    { name: 'stderr', text: String(stderr ?? '') },
    { name: 'dsh-log', text: String(extraText ?? '') },
    { name: 'error', text: String(error ?? '') },
  ]
  const combined = sources.map(item => item.text).join('\n')
  const code = extractDiagnosticCode(combined)
  const order = code !== null
    ? (source => extractDiagnosticCode(source.text) === code ? 0 : 1)
    : timedOut
      ? (source => source.name === 'stdout' ? 0 : source.name === 'stderr' ? 1 : 2)
      : (source => source.name === 'stderr' ? 0 : source.name === 'stdout' ? 1 : 2)
  const ranked = [...sources].sort((a, b) => order(a) - order(b))
  let chosen
  let excerpt = ''
  for (const source of ranked) {
    if (source.text.trim() === '') continue
    const candidate = diagnosticExcerpt(source.text, maxLength, roots)
    if (chosen === undefined) chosen = source
    if (candidate !== '') { chosen = source; excerpt = candidate; break }
  }
  const diagnostics = {}
  if (code !== null) diagnostics.code = code
  if (excerpt !== '') diagnostics.excerpt = excerpt
  if (chosen !== undefined) diagnostics.source = chosen.name
  if (timedOut) {
    diagnostics.timedOut = true
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) diagnostics.timeoutMs = Math.trunc(timeoutMs)
  }
  return Object.keys(diagnostics).length === 0 ? undefined : diagnostics
}

/** Format a concise receipt message for a failed plugin-manager install command. */
export function formatInstallFailureMessage({ action = 'dsh plugin add', timedOut = false, timeoutMs, diagnostics, fallback } = {}) {
  const seconds = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.max(1, Math.round(timeoutMs / 1000)) : null
  const detail = typeof diagnostics?.excerpt === 'string' && diagnostics.excerpt !== '' ? diagnostics.excerpt : undefined
  const code = typeof diagnostics?.code === 'string' && diagnostics.code !== '' ? diagnostics.code : undefined
  if (timedOut) {
    const base = action + ' timed out' + (seconds === null ? '' : ' after ' + seconds + 's')
    return detail === undefined ? base : base + ': ' + detail
  }
  if (code !== undefined && detail !== undefined) return action + ' failed (' + code + '): ' + detail
  if (code !== undefined) return action + ' failed (' + code + ')'
  if (detail !== undefined) return action + ' failed: ' + detail
  return fallback || (action + ' failed')
}

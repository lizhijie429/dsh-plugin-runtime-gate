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
  text = redactDiagnosticPaths(text, roots)
  return sanitizeText(text, maxLength)
}

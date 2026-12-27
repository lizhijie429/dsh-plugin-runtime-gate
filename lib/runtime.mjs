/**
 * Locate and describe a runnable DSH runtime without importing its packages.
 * Supports npm-installed @deepseek-ai/dsh, the self-contained DeepSeek Harness
 * Desktop CLI wrapper, and explicit runtime paths.
 *
 * @module dsh-plugin-runtime-gate/runtime
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runProcess } from './process.mjs'

export class RuntimeResolutionError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'RuntimeResolutionError'
    this.code = code
    this.details = details
  }
}

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

export function parseSemver(version) {
  const m = SEMVER_RE.exec(String(version ?? '').trim())
  if (m === null) return undefined
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] === undefined ? [] : m[4].split('.').map(part => /^\d+$/.test(part) ? Number(part) : part),
  }
}

function compareIdentifier(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'number') return -1
  if (typeof b === 'number') return 1
  return a < b ? -1 : a > b ? 1 : 0
}

export function compareSemver(a, b) {
  const pa = parseSemver(a), pb = parseSemver(b)
  if (pa === undefined && pb === undefined) return 0
  if (pa === undefined) return -1
  if (pb === undefined) return 1
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] - pb[key]
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0
  if (pa.pre.length === 0) return 1
  if (pb.pre.length === 0) return -1
  const length = Math.max(pa.pre.length, pb.pre.length)
  for (let i = 0; i < length; i++) {
    if (pa.pre[i] === undefined) return -1
    if (pb.pre[i] === undefined) return 1
    const c = compareIdentifier(pa.pre[i], pb.pre[i])
    if (c !== 0) return c
  }
  return 0
}

/** Declared and tested DSH baseline. Keep this in sync with package.json engines.dsh. */
export const SUPPORTED_DSH_RANGE = '^0.3.0-rc.4 || ^0.4.0-rc.1'

function caretUpperBound(version) {
  const parsed = parseSemver(version)
  if (parsed === undefined) return undefined
  if (parsed.major > 0) return `${parsed.major + 1}.0.0-0`
  if (parsed.minor > 0) return `0.${parsed.minor + 1}.0-0`
  return `0.0.${parsed.patch + 1}-0`
}

function satisfiesComparator(version, token) {
  const match = /^(<=|>=|<|>|=|\^)?\s*(.+)$/.exec(token)
  if (match === null || parseSemver(match[2]) === undefined) return false
  const operator = match[1] ?? '='
  const raw = match[2]
  if (operator === '^') {
    const upper = caretUpperBound(raw)
    return upper !== undefined && compareSemver(version, raw) >= 0 && compareSemver(version, upper) < 0
  }
  const comparison = compareSemver(version, raw)
  if (operator === '>=') return comparison >= 0
  if (operator === '>') return comparison > 0
  if (operator === '<=') return comparison <= 0
  if (operator === '<') return comparison < 0
  return comparison === 0
}

/**
 * Minimal semver range evaluator for the forms declared by this package:
 * caret/exact/comparator tokens joined by spaces, with `||` alternatives.
 * Prerelease identifiers participate in comparisons (includePrerelease-style),
 * so `0.4.0-alpha.1` is below `0.4.0-rc.1` and excluded by the baseline.
 */
export function satisfiesSemverRange(version, range = SUPPORTED_DSH_RANGE) {
  if (parseSemver(version) === undefined || typeof range !== 'string') return false
  const alternatives = range.split('||').map(part => part.trim()).filter(Boolean)
  if (alternatives.length === 0) return false
  return alternatives.some(part => {
    const tokens = part.split(/\s+/).filter(Boolean)
    return tokens.length > 0 && tokens.every(token => satisfiesComparator(version, token))
  })
}

/** Declared and tested support baseline: `^0.3.0-rc.4 || ^0.4.0-rc.1`. */
export function isSupportedDshVersion(version) {
  return satisfiesSemverRange(version, SUPPORTED_DSH_RANGE)
}

export function parseVersionFromText(text) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (parseSemver(trimmed) !== undefined) return trimmed
  }
  const match = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)\b/.exec(String(text ?? ''))
  return match === null ? undefined : match[1]
}

function expandHome(value) {
  if (value === '~') return os.homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(os.homedir(), value.slice(2))
  return value
}

function nodeRuntime(binPath, source, nodeExecutable) {
  const packageDir = path.dirname(path.dirname(binPath))
  const command = nodeExecutable ?? process.execPath
  const env = process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}
  return { kind: 'node', command, argsPrefix: [binPath], env, packageDir, binPath, source }
}

function desktopCandidateFromExe(exePath, source) {
  try {
    if (!fs.statSync(exePath).isFile()) return undefined
  } catch {
    return undefined
  }
  const dir = path.dirname(exePath)
  let resourcesDir
  if (path.basename(dir) === 'MacOS' && path.basename(path.dirname(dir)) === 'Contents') resourcesDir = path.join(path.dirname(dir), 'Resources')
  else resourcesDir = path.join(dir, 'resources')
  const appAsar = path.join(resourcesDir, 'app.asar')
  try {
    // Electron's patched fs presents app.asar as a virtual directory, so accept any existing stat.
    fs.statSync(appAsar)
  } catch { return undefined }
  const desktopCli = path.join(resourcesDir, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
  return { kind: 'desktop', command: exePath, argsPrefix: ['--expose-internals', desktopCli], env: { ELECTRON_RUN_AS_NODE: '1' }, packageDir: path.join(resourcesDir, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh'), appAsar, source }
}

function desktopCandidateFromAsarPath(asarChildPath, source, nodeExecutable) {
  const normalized = asarChildPath.replace(/\\/g, '/')
  const lower = normalized.toLowerCase()
  const marker = lower.indexOf('/app.asar/')
  if (marker === -1) return undefined
  const resourcesDir = normalized.slice(0, marker)
  const appRoot = path.dirname(resourcesDir)
  const possibleExe = process.platform === 'win32'
    ? [path.join(appRoot, 'DeepSeek Harness.exe')]
    : process.platform === 'darwin'
      ? [path.join(appRoot, 'MacOS', 'DeepSeek Harness')]
      : [path.join(appRoot, 'deepseek-harness'), path.join(appRoot, 'DeepSeek Harness')]
  const exe = possibleExe.find(candidate => { try { return fs.statSync(candidate).isFile() } catch { return false } })
  if (exe !== undefined) return desktopCandidateFromExe(exe, source)
  // Host plugin invoked inside Electron: process.execPath is already the app executable.
  if (process.versions.electron && typeof nodeExecutable === 'string') return desktopCandidateFromExe(nodeExecutable, source)
  return undefined
}

function readSmallText(file) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > 64 * 1024) return undefined
    return fs.readFileSync(file, 'utf8')
  } catch { return undefined }
}

function candidateFromShim(file, source) {
  const text = readSmallText(file)
  if (text !== undefined && /app\.asar|dsh-desktop-host/i.test(text)) {
    let resourcesDir
    const normalized = path.resolve(file).replace(/\\/g, '/').toLowerCase()
    const idx = normalized.indexOf('/resources/runtime/cli/bin/')
    if (idx !== -1) resourcesDir = path.resolve(path.dirname(file), '../../..')
    else {
      const asarIdx = normalized.indexOf('/resources/app.asar')
      if (asarIdx !== -1) resourcesDir = path.resolve(file.slice(0, asarIdx + '/resources'.length))
    }
    if (resourcesDir !== undefined) {
      const appRoot = path.dirname(resourcesDir)
      const exeNames = process.platform === 'win32'
        ? ['DeepSeek Harness.exe']
        : process.platform === 'darwin' ? [path.join('MacOS', 'DeepSeek Harness')] : ['deepseek-harness', 'DeepSeek Harness']
      for (const name of exeNames) {
        const exe = path.join(appRoot, name)
        const candidate = desktopCandidateFromExe(exe, source)
        if (candidate !== undefined) return candidate
      }
    }
  }
  const dir = path.dirname(path.resolve(file))
  for (const relative of [path.join('node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'), path.join('..', 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')]) {
    const bin = path.resolve(dir, relative)
    try { if (fs.statSync(bin).isFile()) return nodeRuntime(bin, source) } catch {}
  }
  try {
    const real = fs.realpathSync(file)
    if (real !== file) return candidateFromFile(real, source)
  } catch {}
  return undefined
}

function candidateFromFile(file, source, nodeExecutable) {
  const absolute = path.resolve(file)
  const lower = absolute.toLowerCase()
  if (/app\.asar[\\/]/.test(lower)) {
    const desktop = desktopCandidateFromAsarPath(absolute, source, nodeExecutable)
    if (desktop !== undefined) return desktop
  }
  if (lower.endsWith('.json') && path.basename(lower) === 'package.json') {
    const manifest = JSON.parse(fs.readFileSync(absolute, 'utf8').replace(/^\uFEFF/, ''))
    if (manifest?.name === '@deepseek-ai/dsh') {
      const bin = path.join(path.dirname(absolute), 'lib', 'bin.js')
      return nodeRuntime(bin, source, nodeExecutable)
    }
    return undefined
  }
  if (lower.endsWith('bin.js') || lower.endsWith('cli.js')) {
    const desktop = candidateFromAsarOrDesktop(absolute, source, nodeExecutable)
    if (desktop !== undefined) return desktop
    if (lower.endsWith('bin.js')) {
      const packageDir = path.dirname(path.dirname(absolute))
      try {
        const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8').replace(/^\uFEFF/, ''))
        if (manifest?.name === '@deepseek-ai/dsh') return nodeRuntime(absolute, source, nodeExecutable)
      } catch {}
    }
  }
  if (lower.endsWith('.exe') || (!path.extname(absolute) && process.platform !== 'win32')) {
    const desktop = desktopCandidateFromExe(absolute, source)
    if (desktop !== undefined) return desktop
  }
  if (lower.endsWith('.cmd') || lower.endsWith('.bat') || lower.endsWith('.ps1') || lower.endsWith('/dsh') || lower.endsWith('\\dsh')) {
    return candidateFromShim(absolute, source)
  }
  return undefined
}

function candidateFromAsarOrDesktop(file, source, nodeExecutable) {
  const normalized = file.replace(/\\/g, '/').toLowerCase()
  if (normalized.includes('/app.asar/')) return desktopCandidateFromAsarPath(file, source, nodeExecutable)
  // A dsh-desktop-host CLI path next to an exe.
  const marker = normalized.indexOf('/dsh-desktop-host/')
  if (marker !== -1) {
    const resourcesIdx = path.dirname(file).split(path.sep)
    // `.../resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js`
    const appAsarIdx = normalized.lastIndexOf('/app.asar/')
    if (appAsarIdx !== -1) return desktopCandidateFromAsarPath(file, source, nodeExecutable)
  }
  return undefined
}

function candidateFromDirectory(dir, source, nodeExecutable) {
  const absolute = path.resolve(dir)
  const manifestPath = path.join(absolute, 'package.json')
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''))
    if (manifest?.name === '@deepseek-ai/dsh' && fs.existsSync(path.join(absolute, 'lib', 'bin.js'))) {
      return nodeRuntime(path.join(absolute, 'lib', 'bin.js'), source, nodeExecutable)
    }
  } catch {}
  const exeNames = process.platform === 'win32'
    ? ['DeepSeek Harness.exe']
    : process.platform === 'darwin' ? ['DeepSeek Harness'] : ['deepseek-harness', 'DeepSeek Harness']
  for (const name of exeNames) {
    const candidate = desktopCandidateFromExe(path.join(absolute, name), source)
    if (candidate !== undefined) return candidate
  }
  if (path.basename(absolute) === 'resources') {
    const appRoot = path.dirname(absolute)
    for (const name of exeNames) {
      const candidate = desktopCandidateFromExe(path.join(appRoot, name), source)
      if (candidate !== undefined) return candidate
    }
  }
  return undefined
}

function candidateFromValue(value, { source = 'explicit', nodeExecutable } = {}) {
  const raw = String(value ?? '').trim()
  if (raw === '') return undefined
  const expanded = expandHome(raw)
  // Plain Node cannot stat inside Electron's app.asar, but an ASAR child path
  // still identifies the sibling Desktop executable purely syntactically.
  if (/app\.asar[\\/]/i.test(expanded)) {
    const desktop = desktopCandidateFromAsarPath(expanded, source, nodeExecutable)
    if (desktop !== undefined) return desktop
  }
  let stat
  try { stat = fs.statSync(expanded) } catch { return undefined }
  if (stat.isDirectory()) return candidateFromDirectory(expanded, source, nodeExecutable)
  if (stat.isFile()) return candidateFromFile(expanded, source, nodeExecutable)
  return undefined
}

function desktopAutoCandidates(env) {
  const out = []
  const push = (file, source = 'desktop') => { if (file && fs.existsSync(file)) out.push(file) }
  if (env.DSH_DESKTOP_EXE) push(expandHome(env.DSH_DESKTOP_EXE), 'desktop-env')
  if (env.DSH_DESKTOP_INSTALL_DIR) {
    const root = expandHome(env.DSH_DESKTOP_INSTALL_DIR)
    push(path.join(root, process.platform === 'win32' ? 'DeepSeek Harness.exe' : 'DeepSeek Harness'), 'desktop-env')
  }
  if (process.platform === 'win32') {
    const bases = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Programs') : undefined].filter(Boolean)
    for (const base of bases) push(path.join(base, 'DeepSeek Harness', 'DeepSeek Harness.exe'))
  } else if (process.platform === 'darwin') {
    push('/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness')
    push(path.join(os.homedir(), 'Applications', 'DeepSeek Harness.app', 'Contents', 'MacOS', 'DeepSeek Harness'))
  }
  return out
}

function pathShimCandidates(env) {
  const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? ''
  const delimiter = process.platform === 'win32' ? ';' : ':'
  const names = process.platform === 'win32' ? ['dsh.cmd', 'dsh.exe', 'dsh.bat', 'dsh'] : ['dsh']
  const found = []
  for (const dir of pathValue.split(delimiter).filter(Boolean)) {
    for (const name of names) {
      const file = path.join(dir, name)
      try { if (fs.statSync(file).isFile()) found.push(file) } catch {}
    }
  }
  return found
}

function projectCandidates(startDirs) {
  const found = []
  const seen = new Set()
  for (const start of startDirs.filter(Boolean)) {
    let dir = path.resolve(start)
    for (let depth = 0; depth < 12; depth++) {
      if (seen.has(dir)) break
      seen.add(dir)
      const pkg = path.join(dir, 'node_modules', '@deepseek-ai', 'dsh')
      if (fs.existsSync(path.join(pkg, 'package.json'))) found.push(pkg)
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  return found
}

function candidateKey(candidate) {
  return candidate.kind + '|' + candidate.command + '|' + candidate.argsPrefix.join(' ').toLowerCase()
}

function dedupeCandidates(candidates) {
  const seen = new Set()
  return candidates.filter(candidate => {
    if (candidate === undefined) return false
    const key = candidateKey(candidate)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Run any DSH CLI command with the selected runtime. */
export function runRuntime(runtime, args, { env, cwd, timeoutMs = 120000, maxOutputBytes = 256 * 1024 } = {}) {
  return runProcess(runtime.command, [...runtime.argsPrefix, ...args], {
    cwd,
    env: { ...(env ?? process.env), ...runtime.env },
    timeoutMs,
    maxOutputBytes,
  })
}

/** Read the exact runtime version with `<runtime> --version`. */
export async function getRuntimeVersion(runtime, { env, cwd, timeoutMs = 15000 } = {}) {
  if (runtime.version !== undefined) return runtime.version
  const result = await runRuntime(runtime, ['--version'], { env, cwd, timeoutMs, maxOutputBytes: 16 * 1024 })
  const version = parseVersionFromText(result.stdout) ?? parseVersionFromText(result.stderr)
  if (!result.ok || version === undefined) {
    throw new RuntimeResolutionError('runtime-probe-failed', 'could not read DSH runtime version from ' + runtime.command + ': ' + String(result.error ?? result.stderr ?? '').slice(0, 200), { runtime: runtime.source, exitCode: result.code ?? null })
  }
  runtime.version = version
  return version
}

/**
 * Resolve a usable, supported DSH runtime.
 * @param {{dsh?:string,cwd?:string,pluginDir?:string,env?:Record<string,string|undefined>,nodeExecutable?:string}} [options]
 */
export async function resolveRuntime(options = {}) {
  const env = options.env ?? process.env
  const cwd = options.cwd ?? process.cwd()
  const pluginDir = options.pluginDir ?? cwd
  const nodeExecutable = options.nodeExecutable ?? process.execPath
  const explicit = String(options.dsh ?? env.DSH_RUNTIME_PATH ?? env.DSH_INSTALL_DIR ?? '').trim()
  if (explicit !== '') {
    if (parseSemver(explicit) !== undefined) {
      const candidates = dedupeCandidates([
        ...projectCandidates([pluginDir, cwd]).map(dir => candidateFromDirectory(dir, 'project')),
        ...desktopAutoCandidates(env).map(file => candidateFromExeOrUndefined(file, 'desktop')),
        ...pathShimCandidates(env).map(file => candidateFromFile(file, 'path', nodeExecutable)),
      ])
      const probeErrors = []
      let probed = 0
      for (const candidate of candidates) {
        let version
        try {
          version = await getRuntimeVersion(candidate, { env, cwd })
          probed += 1
        } catch (error) {
          probeErrors.push(error instanceof Error ? error.message : String(error))
          continue
        }
        if (version !== explicit) continue
        if (!isSupportedDshVersion(version)) throw new RuntimeResolutionError('runtime-unsupported', 'DSH ' + version + ' is outside the supported ' + SUPPORTED_DSH_RANGE + ' baseline')
        return candidate
      }
      if (candidates.length > 0 && probed === 0) {
        throw new RuntimeResolutionError('runtime-probe-failed', 'found ' + candidates.length + ' DSH runtime candidate(s) for ' + explicit + ' but none could be executed or queried with --version: ' + (probeErrors[0] ?? 'probe failed'), { candidates: candidates.length })
      }
      throw new RuntimeResolutionError('runtime-unavailable', 'no local DSH runtime with version ' + explicit + ' was found; install @deepseek-ai/dsh@' + explicit + ' or pass --dsh <path>')
    }
    let candidate = candidateFromValue(explicit, { source: 'explicit', nodeExecutable })
    if (candidate === undefined && env.DSH_INSTALL_DIR && explicit === env.DSH_INSTALL_DIR) {
      const pkg = path.join(expandHome(explicit), 'node_modules', '@deepseek-ai', 'dsh')
      candidate = candidateFromDirectory(pkg, 'env')
    }
    if (candidate === undefined) throw new RuntimeResolutionError('runtime-unavailable', 'could not resolve DSH runtime from ' + explicit + '; expected @deepseek-ai/dsh package dir, lib/bin.js, package.json, DeepSeek Harness executable, or resources/runtime/cli/bin/dsh.cmd')
    const version = await getRuntimeVersion(candidate, { env, cwd })
    if (!isSupportedDshVersion(version)) throw new RuntimeResolutionError('runtime-unsupported', 'DSH ' + version + ' is outside the supported ' + SUPPORTED_DSH_RANGE + ' baseline (resolved from ' + explicit + ')')
    return candidate
  }

  const candidates = dedupeCandidates([
    ...projectCandidates([pluginDir, cwd]).map(dir => candidateFromDirectory(dir, 'project', nodeExecutable)),
    ...desktopAutoCandidates(env).map(file => candidateFromExeOrUndefined(file, 'desktop')),
    ...pathShimCandidates(env).map(file => candidateFromFile(file, 'path', nodeExecutable)),
  ])
  const resolved = []
  const probeErrors = []
  for (const candidate of candidates) {
    try {
      const version = await getRuntimeVersion(candidate, { env, cwd })
      resolved.push({ candidate, version })
    } catch (error) {
      probeErrors.push(error instanceof Error ? error.message : String(error))
    }
  }
  if (resolved.length === 0) {
    if (candidates.length > 0) {
      throw new RuntimeResolutionError('runtime-probe-failed', 'found ' + candidates.length + ' DSH runtime candidate(s) but none could be executed or queried with --version: ' + (probeErrors[0] ?? 'probe failed'), { candidates: candidates.length })
    }
    throw new RuntimeResolutionError('runtime-unavailable', 'no DSH runtime found. Install @deepseek-ai/dsh matching ' + SUPPORTED_DSH_RANGE + ' in the project, run inside DeepSeek Harness Desktop, or pass --dsh <path>')
  }
  const supported = resolved.filter(item => isSupportedDshVersion(item.version))
  if (supported.length === 0) {
    throw new RuntimeResolutionError('runtime-unsupported', 'found DSH runtime(s) ' + resolved.map(item => item.version).join(', ') + ', but none satisfies ' + SUPPORTED_DSH_RANGE)
  }
  supported.sort((a, b) => compareSemver(b.version, a.version))
  return supported[0].candidate
}

function candidateFromExeOrUndefined(file, source) {
  try { return candidateFromExe(file, source) } catch { return undefined }
}
function candidateFromExe(file, source) {
  const absolute = path.resolve(file)
  if (fs.existsSync(absolute)) {
    const direct = desktopCandidateFromExe(absolute, source)
    if (direct !== undefined) return direct
  }
  return candidateFromValue(absolute, { source })
}

/** Classify a path/executable without running it (used by tests and diagnostics). */
export function describeRuntimePath(value, options = {}) {
  return candidateFromValue(value, { source: options.source ?? 'explicit', nodeExecutable: options.nodeExecutable })
}

export function describeRuntime(runtime) {
  return {
    kind: runtime.kind,
    version: runtime.version,
    source: runtime.source,
    command: runtime.command,
    argsPrefix: [...runtime.argsPrefix],
    supported: runtime.version === undefined ? undefined : isSupportedDshVersion(runtime.version),
  }
}

export function resolveNodeExecutable(env = process.env) {
  if (typeof env.DSH_NODE_EXECUTABLE === 'string' && env.DSH_NODE_EXECUTABLE.trim() !== '') return { command: expandHome(env.DSH_NODE_EXECUTABLE.trim()), env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {} }
  if (process.versions.electron) return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } }
  return { command: process.execPath, env: {} }
}

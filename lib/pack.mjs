/**
 * Turn a plugin directory or tarball into the packed artifact that DSH will install.
 * Author mode uses `npm pack` so `files`/`.npmignore`/prepack semantics match a real
 * publish; installed mode (used by the Host settings page) packs the already-installed
 * directory directly without running lifecycle scripts.
 *
 * @module dsh-plugin-runtime-gate/pack
 */
import fs from 'node:fs'
import path from 'node:path'
import { buildCleanEnv } from './env.mjs'
import { findExecutableOnPath, runProcess, sanitizeDiagnostic } from './process.mjs'
import { createTarGz, filesDigest, readPackageJsonFromTarGz, readTarGz, tarballIntegrity } from './tar.mjs'

export class PackError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'PackError'
    this.code = code
  }
}

function parseManifest(text) {
  let clean = text
  if (clean.charCodeAt(0) === 0xfeff) clean = clean.slice(1)
  const manifest = JSON.parse(clean)
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('package.json must be a JSON object')
  if (typeof manifest.name !== 'string' || manifest.name.trim() === '') throw new Error('package.json must declare a non-empty name')
  if (typeof manifest.version !== 'string' || manifest.version.trim() === '') throw new Error('package.json must declare a non-empty version')
  return manifest
}

export function readDirectoryManifest(dir) {
  const manifestPath = path.join(path.resolve(dir), 'package.json')
  let text
  try { text = fs.readFileSync(manifestPath, 'utf8') } catch (error) { throw new PackError('pack-failed', 'cannot read ' + manifestPath + ': ' + (error instanceof Error ? error.message : String(error))) }
  try { return parseManifest(text) } catch (error) { throw new PackError('pack-failed', 'invalid package.json: ' + (error instanceof Error ? error.message : String(error))) }
}

export function manifestKind(manifest) {
  const kinds = []
  if (manifest?.dsh?.bundle !== undefined) kinds.push('bundle')
  if (manifest?.dsh?.client !== undefined) kinds.push('client')
  return kinds.length === 0 ? ['plain'] : kinds
}

function settleArtifact({ buffer, sourceType, packedBy, manifest, tarballPath }) {
  let entries
  try { entries = readTarGz(buffer) } catch (error) { throw new PackError('pack-failed', 'packed tarball is unreadable: ' + (error instanceof Error ? error.message : String(error))) }
  let tarManifest
  try { tarManifest = readPackageJsonFromTarGz(buffer) } catch (error) { throw new PackError('pack-failed', 'packed tarball does not contain a readable package.json: ' + (error instanceof Error ? error.message : String(error))) }
  const effective = manifest ?? tarManifest
  if (effective.name !== tarManifest.name || effective.version !== tarManifest.version) {
    throw new PackError('pack-failed', 'packed manifest differs from source manifest (expected ' + effective.name + '@' + effective.version + ', got ' + tarManifest.name + '@' + tarManifest.version + ')')
  }
  return {
    tarballPath,
    tarballBuffer: buffer,
    tarballSha512: tarballIntegrity(buffer),
    filesSha256: filesDigest(entries),
    fileCount: entries.length,
    entries,
    manifest: tarManifest,
    manifestKind: manifestKind(tarManifest),
    sourceType,
    packedBy,
  }
}

function runNpmInvocation(args, { cwd, env, timeoutMs = 120000 }) {
  const clean = buildCleanEnv(env ?? process.env).env
  const candidates = []
  const npmExecPath = (env ?? process.env).npm_execpath
  if (typeof npmExecPath === 'string' && /\.(?:c?js|mjs)$/i.test(npmExecPath) && fs.existsSync(npmExecPath)) {
    candidates.push({ command: process.execPath, args: [npmExecPath, ...args], env: process.versions.electron ? { ...clean, ELECTRON_RUN_AS_NODE: '1' } : clean })
  }
  const nodeDir = path.dirname(process.execPath)
  for (const cli of [
    path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]) {
    try { if (fs.statSync(cli).isFile()) candidates.push({ command: process.execPath, args: [cli, ...args], env: process.versions.electron ? { ...clean, ELECTRON_RUN_AS_NODE: '1' } : clean }) } catch {}
  }
  const npmPath = findExecutableOnPath(['npm'], clean)
  if (npmPath !== undefined) {
    const npmDir = path.dirname(npmPath)
    for (const cli of [path.join(npmDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(npmDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')]) {
      try {
        if (fs.statSync(cli).isFile()) candidates.push({ command: process.execPath, args: [cli, ...args], env: process.versions.electron ? { ...clean, ELECTRON_RUN_AS_NODE: '1' } : clean })
      } catch {}
    }
    if (/\.(?:c?js|mjs)$/i.test(npmPath)) candidates.push({ command: process.execPath, args: [npmPath, ...args], env: process.versions.electron ? { ...clean, ELECTRON_RUN_AS_NODE: '1' } : clean })
    else if (process.platform === 'win32') {
      const quoted = [npmPath, ...args].map(value => /[\s&|<>^]/.test(value) ? '"' + value.replace(/"/g, '\\"') + '"' : value).join(' ')
      candidates.push({ command: clean.ComSpec ?? clean.COMSPEC ?? 'cmd.exe', args: ['/d', '/s', '/c', '"' + quoted + '"'], env: clean, windowsVerbatimArguments: true })
    } else candidates.push({ command: npmPath, args, env: clean })
  }
  return { candidates, cwd, timeoutMs }
}

function parseNpmPackOutput(stdout) {
  const start = stdout.indexOf('[')
  const end = stdout.lastIndexOf(']')
  if (start === -1 || end === -1 || end < start) return undefined
  try {
    const parsed = JSON.parse(stdout.slice(start, end + 1))
    return Array.isArray(parsed) && parsed.length > 0 ? parsed[0] : undefined
  } catch { return undefined }
}

async function packWithNpm(pluginDir, { tempDir, env, ignoreScripts, timeoutMs = 120000 }) {
  const args = ['pack', '--json', '--pack-destination', tempDir]
  if (ignoreScripts) args.push('--ignore-scripts')
  const { candidates } = runNpmInvocation(args, { cwd: pluginDir, env, timeoutMs })
  if (candidates.length === 0) throw new PackError('pack-failed', 'npm is required to pack a local plugin directory; install npm or pass a prebuilt .tgz')
  let lastDiagnostic = ''
  for (const candidate of candidates) {
    const result = await runProcess(candidate.command, candidate.args, { cwd: pluginDir, env: candidate.env, timeoutMs, maxOutputBytes: 256 * 1024, windowsVerbatimArguments: candidate.windowsVerbatimArguments === true })
    if (!result.ok) { lastDiagnostic = sanitizeDiagnostic(result.stderr || result.stdout || result.error || 'npm pack failed'); continue }
    const info = parseNpmPackOutput(result.stdout)
    if (info === undefined || typeof info.filename !== 'string') { lastDiagnostic = 'npm pack did not return JSON metadata'; continue }
    const tarballPath = path.resolve(tempDir, info.filename)
    try {
      const buffer = fs.readFileSync(tarballPath)
      return { info, tarballPath, buffer }
    } catch (error) { lastDiagnostic = 'cannot read packed tarball: ' + (error instanceof Error ? error.message : String(error)) }
  }
  throw new PackError('pack-failed', 'npm pack failed: ' + (lastDiagnostic || 'unknown error'))
}

function collectDirectoryFiles(dir, relative = '', out = []) {
  const entries = fs.readdirSync(path.join(dir, relative), { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    const rel = relative === '' ? entry.name : relative + '/' + entry.name
    const full = path.join(dir, rel)
    if (entry.isDirectory()) collectDirectoryFiles(dir, rel, out)
    else if (entry.isFile()) out.push({ path: 'package/' + rel, data: fs.readFileSync(full) })
  }
  return out
}

/** Pack an already-installed directory directly (no lifecycle scripts). */
export function packInstalledDirectory(dir) {
  const absolute = path.resolve(dir)
  const manifest = readDirectoryManifest(absolute)
  const entries = collectDirectoryFiles(absolute)
  if (!entries.some(entry => entry.path === 'package/package.json')) entries.unshift({ path: 'package/package.json', data: fs.readFileSync(path.join(absolute, 'package.json')) })
  const buffer = createTarGz(entries)
  return settleArtifact({ buffer, sourceType: 'installed-dir', packedBy: 'direct', manifest, tarballPath: undefined })
}

/**
 * Pack or read a plugin artifact.
 * @param {string} input - plugin directory or .tgz/.tar.gz path
 * @param {{tempDir:string,installed?:boolean,ignoreScripts?:boolean,env?:Record<string,string|undefined>,timeoutMs?:number}} options
 */
export async function packPlugin(input, options) {
  const absolute = path.resolve(input)
  let stat
  try { stat = fs.statSync(absolute) } catch { throw new PackError('pack-failed', 'plugin path does not exist: ' + input) }
  if (stat.isFile()) {
    if (!/\.(?:tgz|tar\.gz)$/i.test(absolute)) throw new PackError('pack-failed', 'plugin file must be a .tgz/.tar.gz tarball: ' + input)
    const buffer = fs.readFileSync(absolute)
    return settleArtifact({ buffer, sourceType: 'tarball', packedBy: 'provided', tarballPath: absolute })
  }
  if (!stat.isDirectory()) throw new PackError('pack-failed', 'plugin path must be a directory or tarball: ' + input)
  if (options.installed === true) return packInstalledDirectory(absolute)
  const manifest = readDirectoryManifest(absolute)
  const tempDir = options.tempDir
  fs.mkdirSync(tempDir, { recursive: true })
  const before = new Set(fs.readdirSync(tempDir))
  const { tarballPath, buffer } = await packWithNpm(absolute, { tempDir, env: options.env, ignoreScripts: options.ignoreScripts === true, timeoutMs: options.timeoutMs ?? 120000 })
  void before
  return settleArtifact({ buffer, sourceType: 'local-dir', packedBy: 'npm-pack', manifest, tarballPath })
}

/** Format a short human label for the artifact digest. */
export function shortDigest(value) {
  const text = String(value ?? '')
  const body = text.startsWith('sha256:') ? text.slice(7) : text.includes('-') ? text.slice(text.indexOf('-') + 1) : text
  return body.length > 16 ? body.slice(0, 16) + '…' : body
}

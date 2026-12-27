/**
 * Orchestrate one runtime verification: pack -> isolated profile install -> real
 * headless loop with loopback mock LLM -> assertions -> receipt -> cleanup.
 *
 * @module dsh-plugin-runtime-gate/verify
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { buildCleanEnv } from './env.mjs'
import { resolveRuntime, runRuntime } from './runtime.mjs'
import {
  findDiagnosticPointer,
  formatInstallFailureMessage,
  isNetworkDiagnosticCode,
  readContainedTextFile,
  redactDiagnosticPaths,
  runProcess,
  sanitizeDiagnostic,
  sanitizeText,
  summarizeProcessDiagnostics,
} from './process.mjs'
import { packPlugin, readDirectoryManifest } from './pack.mjs'
import { createProbeTarball } from './probe-package.mjs'
import { startMockLlmServer } from './mock-llm.mjs'
import { PACKAGE_NAME, PROBE_ID, packageVersion } from './version.mjs'
import { ScenarioConfigError, SCENARIO_CONFIG_FILENAME, findScenarioConfig, readScenarioConfig } from './scenario.mjs'
import { auditComposition, safePackagePath } from './composition.mjs'
import { stripPackagePrefix } from './tar.mjs'
import {
  GENERIC_FS_PROBE_FILE,
  GENERIC_PROBE_MARKER,
  diffSnapshots,
  evaluateGenericGate,
  evaluateScenario,
  evaluateUninstall,
  parseHeadlessEvents,
  summarizeRunEvents,
  snapshotDirectory,
  targetEntries,
} from './assertions.mjs'
import { finalizeReceipt, summarizeChecks } from './receipt.mjs'
import { resolveStateDir, upsertReceipt } from './registry.mjs'

const PROFILE_NAME = 'headless'
const DEFAULT_TIMEOUT_MS = 180000
const MAX_RECEIPT_TEXT = 800
const HOST_SERVICES_MODES = new Set(['none', 'web'])

export class VerifySetupError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'VerifySetupError'
    this.code = code
    this.details = details
  }
}

function yamlSingle(value) {
  return "'" + String(value).replace(/'/g, "''") + "'"
}

export function writeOverlays(dir, { targetName, plainTarget, plainCompanions = [], hostServices = 'none' }) {
  const rows = []
  if (plainTarget) {
    rows.push('    - id: runtime-gate-target', '      name: ' + yamlSingle(targetName))
  }
  plainCompanions.forEach((name, index) => {
    rows.push('    - id: ' + yamlSingle('runtime-gate-companion-' + (index + 1)), '      name: ' + yamlSingle(name))
  })
  // Probe last: its normal (tail) sentinels are appended after every target or
  // companion listener that registered during boot. Its own apply waits for a
  // short settle window so delayed target registrations land before the tails.
  rows.push(
    '    - id: runtime-gate-probe',
    '      name: ' + yamlSingle('dsh-runtime-gate-probe'),
  )
  const mainPath = path.join(dir, 'profile-overlay.yml')
  fs.writeFileSync(mainPath, '- insert:\n' + rows.join('\n') + '\n', 'utf8')
  const probeOnlyPath = path.join(dir, 'profile-overlay-probe-only.yml')
  fs.writeFileSync(probeOnlyPath, '- insert:\n    - id: runtime-gate-probe\n      name: ' + yamlSingle('dsh-runtime-gate-probe') + '\n', 'utf8')
  let hostServicesPath
  if (hostServices === 'web') {
    // Opt-in real DSH host providers (no fake services): webServer, the RPC
    // connection service with its credential source, and workspaceFiles. These
    // are official providers from the installed DSH runtime and stay inside the
    // temporary profile; credentials resolve against the temporary DSH_HOME.
    hostServicesPath = path.join(dir, 'profile-overlay-host-services.yml')
    fs.writeFileSync(hostServicesPath, [
      '- id: credentials',
      '  disabled: false',
      '- insert:',
      '    - id: runtime-gate-workspace-files',
      "      name: '@deepseek-ai/dsh-api-workspace-files'",
      '    - id: runtime-gate-webserver',
      "      name: '@deepseek-ai/dsh-host-webserver'",
      '      config:',
      "        host: '127.0.0.1'",
      '        port: 0',
      '    - id: runtime-gate-connection',
      "      name: '@deepseek-ai/dsh-client-connection'",
      '      config:',
      '        trustedHosts: []',
      '',
    ].join('\n'), 'utf8')
  }
  return { mainPath, probeOnlyPath, hostServicesPath }
}

function noProxyValue(env) {
  const values = []
  for (const key of Object.keys(env ?? {})) {
    if (key.toLowerCase() === 'no_proxy' && typeof env[key] === 'string' && env[key].trim() !== '') values.push(env[key].trim())
  }
  values.push('127.0.0.1', 'localhost', '::1')
  return [...new Set(values.join(',').split(',').map(item => item.trim()).filter(Boolean))].join(',')
}

function dshBaseEnv(parentEnv, extra = {}) {
  const { env } = buildCleanEnv(parentEnv, { extra })
  env.DSH_TELEMETRY_DISABLED = '1'
  env.NO_COLOR = '1'
  env.FORCE_COLOR = '0'
  return env
}

function pluginCommandEnv(parentEnv, home, extraEnv = {}) {
  return dshBaseEnv(parentEnv, { DSH_HOME: home, ...extraEnv })
}

function runEnv(parentEnv, { home, mockUrl, obsPath }) {
  const noProxy = noProxyValue(parentEnv)
  return dshBaseEnv(parentEnv, {
    DSH_HOME: home,
    DEEPSEEK_BASE_URL: mockUrl,
    DEEPSEEK_API_KEY: 'dsh-runtime-gate-mock',
    DSH_RUNTIME_GATE_OBS: obsPath,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  })
}

async function runPluginManager(runtime, args, { parentEnv, home, cwd, timeoutMs, pnpmEnv = {} }) {
  let result
  for (let attempt = 1; attempt <= 2; attempt++) {
    result = await runRuntime(runtime, ['plugin', '--profile', PROFILE_NAME, ...args], {
      env: pluginCommandEnv(parentEnv, home, pnpmEnv),
      cwd,
      timeoutMs,
      maxOutputBytes: 256 * 1024,
    })
    if (result.ok) return result
    const combined = String(result.stdout ?? '') + '\n' + String(result.stderr ?? '') + '\n' + String(result.error ?? '')
    if (attempt < 2 && /EPERM|EBUSY|EAGAIN|ETXTBSY/i.test(combined)) {
      await new Promise(resolve => setTimeout(resolve, 900))
      continue
    }
    return result
  }
  return result
}

function normalizeBuildPackages(value, optionName) {
  const raw = value === undefined ? [] : (Array.isArray(value) ? value : [value])
  const out = []
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim() === '' || /[\r\n\t"'`]/.test(item) || /\s/.test(item)) {
      throw new VerifySetupError('invalid-pnpm-policy', '--' + optionName + ' must be a package name without spaces or quotes')
    }
    const name = item.trim()
    if (!out.includes(name)) out.push(name)
  }
  return out
}

export function normalizePnpmPolicy(options) {
  const allow = normalizeBuildPackages(options.allowBuild, 'allow-build')
  const ignore = normalizeBuildPackages(options.ignoreBuild, 'ignore-build')
  const conflict = allow.find(name => ignore.includes(name))
  if (conflict !== undefined) throw new VerifySetupError('invalid-pnpm-policy', 'package cannot be both allowed and ignored for builds: ' + conflict)
  const allowBuilds = new Map()
  for (const name of allow) allowBuilds.set(name, true)
  for (const name of ignore) allowBuilds.set(name, false)
  let strictDepBuilds = null
  if (options.strictDepBuilds !== undefined && options.strictDepBuilds !== null) {
    if (options.strictDepBuilds === true || options.strictDepBuilds === 'true') strictDepBuilds = true
    else if (options.strictDepBuilds === false || options.strictDepBuilds === 'false') strictDepBuilds = false
    else throw new VerifySetupError('invalid-pnpm-policy', '--strict-dep-builds must be true or false')
  }
  return {
    allowBuilds,
    strictDepBuilds,
    source: allowBuilds.size > 0 || strictDepBuilds !== null ? 'cli' : 'isolated-default',
  }
}

export function normalizeHostServices(value) {
  if (value === undefined || value === null || value === '') return 'none'
  const normalized = String(value).trim().toLowerCase()
  if (!HOST_SERVICES_MODES.has(normalized)) throw new VerifySetupError('invalid-host-services', '--host-services must be one of: none, web')
  return normalized
}

export function pnpmPolicyYaml(policy) {
  const lines = []
  if (policy.strictDepBuilds !== null) lines.push('strictDepBuilds: ' + (policy.strictDepBuilds ? 'true' : 'false'))
  if (policy.allowBuilds.size > 0) {
    lines.push('allowBuilds:')
    for (const [name, allowed] of [...policy.allowBuilds.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      lines.push('  ' + yamlSingle(name) + ': ' + (allowed ? 'true' : 'false'))
    }
  }
  return lines.length === 0 ? '' : lines.join('\n') + '\n'
}

async function applyPnpmPolicy({ runtime, parentEnv, home, cwd, timeoutMs, pnpmEnv, policy, log }) {
  if (policy.source !== 'cli') return
  const workspacePath = path.join(home, 'profiles', PROFILE_NAME, 'pnpm-workspace.yaml')
  if (!fs.existsSync(workspacePath)) {
    log('initializing temporary DSH profile before applying pnpm policy...')
    const init = await runPluginManager(runtime, ['version-exemptions'], { parentEnv, home, cwd, timeoutMs, pnpmEnv })
    if (!init.ok) {
      const diagnostics = summarizeProcessDiagnostics({ stdout: init.stdout, stderr: init.stderr, error: init.error, timedOut: init.timedOut, timeoutMs, roots: [home] })
      throw new VerifySetupError('pnpm-policy-init-failed', formatInstallFailureMessage({ action: 'dsh profile initialization', timedOut: init.timedOut, timeoutMs, diagnostics, fallback: 'could not initialize the temporary headless profile for pnpm policy' }))
    }
  }
  let workspace = fs.readFileSync(workspacePath, 'utf8')
  if (workspace.charCodeAt(0) === 0xfeff) workspace = workspace.slice(1)
  const addition = pnpmPolicyYaml(policy)
  fs.writeFileSync(workspacePath, workspace.trimEnd() + '\n' + addition, 'utf8')
}

function diagnosticsForResult(result, { timeoutMs, roots }) {
  const combinedPointerText = String(result?.stderr ?? '') + '\n' + String(result?.stdout ?? '')
  const pointer = findDiagnosticPointer(combinedPointerText)
  const extraText = pointer === null ? '' : (readContainedTextFile(pointer, roots, 8192) ?? '')
  return summarizeProcessDiagnostics({
    stdout: result?.stdout,
    stderr: result?.stderr,
    error: result?.error,
    timedOut: result?.timedOut === true,
    timeoutMs,
    extraText,
    roots,
  })
}

function readJson(file) {
  let text = fs.readFileSync(file, 'utf8')
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  return JSON.parse(text)
}

const TEMP_REMOVE_ATTEMPTS = 15
const TEMP_REMOVE_DELAY_MS = 200
const RETRYABLE_REMOVE_CODES = new Set(['EBUSY', 'EMFILE', 'ENFILE', 'ENOTEMPTY', 'EPERM', 'EACCES'])

/**
 * Remove a temporary tree and wait until it is no longer visible. On Windows a
 * directory can be delete-pending while another process still holds a handle:
 * fs.rmSync reports success, yet the name briefly remains in readdir.
 * @param {string} dir
 * @returns {Promise<Error|undefined>}
 */
async function removeTempTree(dir) {
  let lastError
  for (let attempt = 1; attempt <= TEMP_REMOVE_ATTEMPTS; attempt++) {
    lastError = undefined
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      if (!fs.existsSync(dir)) return undefined
      lastError = error
      if (!RETRYABLE_REMOVE_CODES.has(error?.code)) return error instanceof Error ? error : new Error(String(error))
    }
    if (!fs.existsSync(dir)) return undefined
    if (attempt < TEMP_REMOVE_ATTEMPTS) await new Promise(resolve => setTimeout(resolve, TEMP_REMOVE_DELAY_MS))
  }
  return lastError ?? new Error('temporary directory still exists after cleanup')
}

function readObservations(file) {
  try {
    if (!fs.existsSync(file)) return undefined
    return readJson(file)
  } catch {
    return undefined
  }
}

function emptyChecksSkip(level, reason, ids) {
  return ids.map(id => ({ id, level, status: 'skip', message: reason }))
}

function isCompatibilityRejection(text) {
  return /incompatible|requirements\s*\{|installation rejected/i.test(text) && /incompatible|requirements/i.test(text)
}

function isBuildScriptBlocked(text) {
  return /allowBuilds|Ignored build scripts|build scripts|approve-builds|not allowed to run/i.test(text)
}

/** Recursively redact local absolute paths from receipt-shaped data. */
function redactReceiptValue(value, roots = []) {
  if (typeof value === 'string') return redactDiagnosticPaths(value, roots)
  if (Array.isArray(value)) return value.map(item => redactReceiptValue(item, roots))
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) out[key] = redactReceiptValue(item, roots)
    return out
  }
  return value
}

function sanitizeChecks(checks, roots = []) {
  return checks.map(item => {
    const copy = { ...item }
    if (typeof copy.message === 'string') copy.message = sanitizeText(sanitizeDiagnostic(copy.message, MAX_RECEIPT_TEXT, roots), MAX_RECEIPT_TEXT)
    return redactReceiptValue(copy, roots)
  })
}

/** Materialize a BOM-free copy of an L4 profile patch for DSH's YAML reader. */
function sanitizeProfilePatchCopy(source, artifactsDir) {
  let text = fs.readFileSync(source, 'utf8')
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  const destination = path.join(artifactsDir, 'scenario-profile-patch.yml')
  fs.mkdirSync(artifactsDir, { recursive: true })
  fs.writeFileSync(destination, text, 'utf8')
  return destination
}

function buildDeclared(manifest) {
  const engines = manifest !== null && typeof manifest.engines === 'object' && !Array.isArray(manifest.engines) ? manifest.engines : {}
  const range = typeof engines.dsh === 'string' ? engines.dsh : null
  let peerRanges = null
  if (manifest !== null && typeof manifest.peerDependencies === 'object' && manifest.peerDependencies !== null && !Array.isArray(manifest.peerDependencies)) {
    const entries = Object.entries(manifest.peerDependencies).filter(([name]) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'))
    if (entries.length > 0) peerRanges = Object.fromEntries(entries)
  }
  return { range, peerRanges, admitted: null, source: null, exempted: false, exemption: null }
}

function highestLevelFromChecks(checks) {
  const statusOf = level => {
    const rows = checks.filter(item => item.level === level)
    if (rows.length === 0) return 'absent'
    if (rows.some(item => item.status === 'fail')) return 'fail'
    if (rows.some(item => item.status === 'inconclusive')) return 'inconclusive'
    if (rows.every(item => item.status === 'skip')) return 'skip'
    return 'pass'
  }
  let highest = 'L0'
  if (statusOf('L1') === 'pass') highest = 'L1'
  if (highest === 'L1' && statusOf('L2') === 'pass') highest = 'L2'
  if (highest === 'L2' && statusOf('L3') === 'pass') highest = 'L3'
  if (highest === 'L3' && statusOf('L4') === 'pass') highest = 'L4'
  if ((highest === 'L3' || highest === 'L4') && statusOf('L5') === 'pass') highest = 'L5'
  return highest
}

function verdictFromChecks(checks) {
  if (checks.some(item => item.status === 'fail')) return 'fail'
  if (checks.some(item => item.status === 'inconclusive')) return 'inconclusive'
  return 'pass'
}

function fallbackSubjectFromInput(input) {
  const absolute = path.resolve(String(input ?? '.'))
  try {
    const stat = fs.statSync(absolute)
    if (stat.isDirectory()) {
      const manifest = readDirectoryManifest(absolute)
      return { name: manifest.name, version: manifest.version, enginesDsh: null, peerRanges: null, tarballSha512: null, filesSha256: null, fileCount: null, manifestKind: [] , sourceType: 'local-dir', packedBy: null }
    }
  } catch {}
  return { name: path.basename(absolute), version: '0.0.0', enginesDsh: null, peerRanges: null, tarballSha512: null, filesSha256: null, fileCount: null, manifestKind: [], sourceType: 'tarball', packedBy: null }
}
async function runHeadless({ runtime, parentEnv, home, workspace, overlayPaths, prompt, timeoutMs, mock, obsPath }) {
  const before = snapshotDirectory(workspace)
  const args = [
    '--profile', PROFILE_NAME,
    ...overlayPaths.flatMap(file => ['--patch', file]),
    '--json',
    '--permission-mode', 'workspace-write',
    '--approval-policy', 'never',
    prompt,
  ]
  const result = await runRuntime(runtime, args, {
    env: runEnv(parentEnv, { home, mockUrl: mock.url, obsPath }),
    cwd: workspace,
    timeoutMs,
    maxOutputBytes: 512 * 1024,
  })
  const after = snapshotDirectory(workspace)
  const parsed = parseHeadlessEvents(result.stdout)
  const summary = summarizeRunEvents(parsed.events)
  return {
    exitCode: result.code,
    signal: result.signal,
    timedOut: result.timedOut,
    durationMs: result.durationMs,
    stdout: result.stdout,
    stderr: result.stderr,
    error: result.error,
    events: parsed.events,
    invalidLines: parsed.invalidLines,
    toolCalls: summary.toolCalls,
    toolResults: summary.toolResults,
    finalEvent: summary.finalEvent,
    observations: readObservations(obsPath),
    workspaceChanges: diffSnapshots(before, after),
    mockState: mock.getState(),
  }
}

function packFailureReceipt({ options, error, startedAt, startedMs, checks, finish }) {
  checks.push({
    id: 'L0.pack',
    level: 'L0',
    status: 'fail',
    code: error?.code ?? 'pack-failed',
    message: sanitizeDiagnostic(error?.message ?? String(error), MAX_RECEIPT_TEXT),
  })
  checks.push(...emptyChecksSkip('L1', 'artifact packing failed', ['L1.install']))
  checks.push(...emptyChecksSkip('L2', 'artifact packing failed', ['L2.activate']))
  checks.push(...emptyChecksSkip('L3', 'artifact packing failed', ['L3.loop', 'L3.probe-tool', 'L3.fs-chain', 'L3.hook-chain', 'L3.lifecycle', 'L3.workspace', 'L3.runtime-errors']))
  checks.push(...emptyChecksSkip('L4', 'artifact packing failed', ['L4.scenarios']))
  if (options.full) checks.push(...emptyChecksSkip('L5', 'artifact packing failed', ['L5.uninstall']))
}

/** Materialize a packed artifact as a .tgz inside the temp pack directory. */
function ensureTarball(packed, packDir, fallbackName) {
  if (typeof packed.tarballPath === 'string' && packed.tarballPath !== '' && fs.existsSync(packed.tarballPath)) return packed.tarballPath
  const name = String(packed.manifest?.name ?? 'plugin').replace(/[^A-Za-z0-9._@+-]/g, '_')
  const version = String(packed.manifest?.version ?? '0.0.0').replace(/[^A-Za-z0-9._@+-]/g, '_')
  const file = path.join(packDir, fallbackName || (name + '-' + version + '.tgz'))
  fs.writeFileSync(file, packed.tarballBuffer)
  packed.tarballPath = file
  return file
}

async function packAuxiliary(input, { packDir, label, parentEnv, ignoreScripts, timeoutMs }) {
  const dir = path.join(packDir, label)
  fs.mkdirSync(dir, { recursive: true })
  const packed = await packPlugin(input, { tempDir: dir, env: parentEnv, ignoreScripts: ignoreScripts === true, timeoutMs })
  ensureTarball(packed, dir)
  return packed
}

/** Extract a packaged scenario config (and optional package-relative profilePatch) from a tarball. */
function extractScenarioConfigFromTarball(packed, targetDir) {
  if (!Array.isArray(packed?.entries)) return undefined
  const files = new Map()
  for (const entry of packed.entries) {
    const rel = stripPackagePrefix(String(entry.path ?? '').replace(/\\/g, '/'))
    if (rel !== '') files.set(rel, entry.data)
  }
  const configData = files.get(SCENARIO_CONFIG_FILENAME)
  if (configData === undefined) return undefined
  fs.mkdirSync(targetDir, { recursive: true })
  const configFile = path.join(targetDir, SCENARIO_CONFIG_FILENAME)
  fs.writeFileSync(configFile, configData)
  let raw
  try { raw = JSON.parse(Buffer.from(configData).toString('utf8').replace(/^\uFEFF/, '')) } catch { return configFile }
  if (raw === null || typeof raw !== 'object' || raw.profilePatch === undefined) return configFile
  if (typeof raw.profilePatch !== 'string' || raw.profilePatch.trim() === '') throw new ScenarioConfigError('profilePatch must be a non-empty string')
  const relative = safePackagePath(raw.profilePatch)
  if (relative === undefined) throw new ScenarioConfigError('profilePatch must stay inside the packaged plugin: ' + raw.profilePatch)
  const patchData = files.get(relative)
  if (patchData === undefined) throw new ScenarioConfigError('profilePatch file does not exist in tarball: ' + raw.profilePatch)
  const destination = path.join(targetDir, ...relative.split('/'))
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  fs.writeFileSync(destination, patchData)
  return configFile
}

/** Record source Git commit/dirty state for directory inputs when available. */
async function readSourceGit(dir, env) {
  if (typeof dir !== 'string' || dir === '') return null
  const gitEnv = buildCleanEnv(env).env
  try {
    const head = await runProcess('git', ['-C', dir, 'rev-parse', 'HEAD'], { env: gitEnv, timeoutMs: 8000, maxOutputBytes: 4096 })
    if (!head.ok) return null
    const commit = head.stdout.trim()
    if (!/^[0-9a-f]{7,64}$/i.test(commit)) return null
    const status = await runProcess('git', ['-C', dir, 'status', '--porcelain', '--untracked-files=normal'], { env: gitEnv, timeoutMs: 8000, maxOutputBytes: 16384 })
    return { commit, dirty: status.ok ? status.stdout.trim().length > 0 : null }
  } catch { return null }
}

function evaluateArtifactExpectations({ packed, gitInfo, options }) {
  const expectedTarball = typeof options.expectTarballSha512 === 'string' ? options.expectTarballSha512.trim() : ''
  const expectedFiles = typeof options.expectFilesSha256 === 'string' ? options.expectFilesSha256.trim() : ''
  const expectedGit = typeof options.expectGitHead === 'string' ? options.expectGitHead.trim() : ''
  if (expectedTarball === '' && expectedFiles === '' && expectedGit === '') return []
  const mismatches = []
  if (expectedTarball !== '' && expectedTarball !== packed.tarballSha512) mismatches.push('tarballSha512')
  if (expectedFiles !== '' && expectedFiles !== packed.filesSha256) mismatches.push('filesSha256')
  if (expectedGit !== '') {
    if (gitInfo === null || gitInfo === undefined || gitInfo.commit !== expectedGit) mismatches.push('gitHead')
    else if (gitInfo.dirty !== false) mismatches.push('gitHeadDirty')
  }
  const evidence = {
    provided: { tarballSha512: expectedTarball !== '', filesSha256: expectedFiles !== '', gitHead: expectedGit !== '' },
    expected: {
      tarballSha512: expectedTarball === '' ? null : expectedTarball,
      filesSha256: expectedFiles === '' ? null : expectedFiles,
      gitHead: expectedGit === '' ? null : expectedGit,
    },
    actual: { tarballSha512: packed.tarballSha512, filesSha256: packed.filesSha256, gitHead: gitInfo?.commit ?? null },
    mismatches,
    matched: mismatches.length === 0,
  }
  if (mismatches.length > 0) {
    return [{ id: 'L0.expectations', level: 'L0', status: 'fail', code: mismatches.some(item => item.startsWith('gitHead')) ? 'git-head-mismatch' : 'artifact-expectation-mismatch', message: 'artifact does not match the expected reviewed identity: ' + mismatches.join(', '), evidence }]
  }
  return [{ id: 'L0.expectations', level: 'L0', status: 'pass', message: 'artifact matches supplied expectation(s)', evidence }]
}

/** Install an artifact into the temporary profile, optionally granting a temp exact-version exemption. */
async function installWithExemption({ runtime, packed, parentEnv, home, cwd, timeoutMs, pnpmEnv = {}, allowVersion, log }) {
  const name = packed.manifest.name
  const version = packed.manifest.version
  let result = await runPluginManager(runtime, ['add', packed.tarballPath], { parentEnv, home, cwd, timeoutMs, pnpmEnv })
  if (result.ok) return { ok: true, result, compat: false, exemptionGranted: false, exemptionResult: null }
  const combined = String(result.stdout ?? '') + '\n' + String(result.stderr ?? '') + '\n' + String(result.error ?? '')
  const compat = isCompatibilityRejection(combined)
  if (!compat || allowVersion !== true) return { ok: false, result, compat, exemptionGranted: false, exemptionResult: null }
  log('granting temporary exact-version exemption for ' + name + '@' + version + ' on DSH ' + runtime.version + ' (temporary profile only)')
  const grant = await runPluginManager(runtime, ['allow-version', name + '@' + version, '--dsh-version', runtime.version, '--accept-risk'], { parentEnv, home, cwd, timeoutMs, pnpmEnv })
  if (!grant.ok) return { ok: false, result: grant, compat: true, exemptionGranted: false, exemptionResult: grant, originalResult: result }
  log('retrying install with temporary exemption...')
  const retry = await runPluginManager(runtime, ['add', packed.tarballPath], { parentEnv, home, cwd, timeoutMs, pnpmEnv })
  return { ok: retry.ok, result: retry, compat: true, exemptionGranted: true, exemptionResult: grant, originalResult: result }
}

function installedPackageVersion(home, name) {
  try {
    const manifest = readJson(path.join(home, 'profiles', PROFILE_NAME, 'node_modules', ...name.split('/'), 'package.json'))
    return typeof manifest?.version === 'string' ? manifest.version : undefined
  } catch { return undefined }
}

/**
 * Run the full verification pipeline.
 * @param {{input:string,dsh?:string,runtime?:object,configPath?:string,cwd?:string,env?:Record<string,string|undefined>,installed?:boolean,ignoreScripts?:boolean,full?:boolean,keepTemp?:boolean,timeoutMs?:number,installTimeoutMs?:number,register?:boolean,stateDir?:string,keepHistory?:number,tempParent?:string,log?:Function,hostServices?:string,allowBuild?:string[]|string,ignoreBuild?:string[]|string,strictDepBuilds?:boolean|string,preferOffline?:boolean,offline?:boolean,pnpmStore?:string}} [options]
 */
export async function verifyPlugin(options = {}) {
  const startedAt = new Date().toISOString()
  const startedMs = Date.now()
  const parentEnv = options.env ?? process.env
  const log = typeof options.log === 'function' ? options.log : () => {}
  const cwd = options.cwd ?? process.cwd()
  const input = String(options.input ?? '.')
  let pluginDir
  try { if (fs.statSync(path.resolve(input)).isDirectory()) pluginDir = path.resolve(input) } catch {}

  const hostServices = normalizeHostServices(options.hostServices)
  const pnpmPolicy = normalizePnpmPolicy(options)
  const preferOffline = options.preferOffline === true
  const offline = options.offline === true
  const pnpmStore = typeof options.pnpmStore === 'string' && options.pnpmStore.trim() !== '' ? path.resolve(cwd, options.pnpmStore) : undefined
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? Math.trunc(options.timeoutMs) : DEFAULT_TIMEOUT_MS
  const installTimeoutMs = Number.isFinite(options.installTimeoutMs) && options.installTimeoutMs > 0 ? Math.trunc(options.installTimeoutMs) : timeoutMs
  const pnpmEnv = {}
  if (preferOffline) pnpmEnv.pnpm_config_prefer_offline = 'true'
  if (offline) pnpmEnv.pnpm_config_offline = 'true'
  if (pnpmStore !== undefined) pnpmEnv.pnpm_config_store_dir = pnpmStore
  const environment = {
    pnpm: {
      policySource: pnpmPolicy.source,
      strictDepBuilds: pnpmPolicy.strictDepBuilds,
      allowBuilds: Object.fromEntries([...pnpmPolicy.allowBuilds.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
    },
    install: {
      timeoutMs: installTimeoutMs,
      preferOffline,
      offline,
      storeMode: pnpmStore === undefined ? 'default' : 'explicit',
    },
    hostServices,
  }

  const runtime = options.runtime ?? await resolveRuntime({ dsh: options.dsh, cwd, pluginDir, env: parentEnv })
  if (runtime.version === undefined) {
    const { getRuntimeVersion } = await import('./runtime.mjs')
    runtime.version = await getRuntimeVersion(runtime, { env: dshBaseEnv(parentEnv), cwd })
  }
  const dshVersion = runtime.version
  const tempParent = options.tempParent === undefined ? os.tmpdir() : path.resolve(String(options.tempParent))
  fs.mkdirSync(tempParent, { recursive: true })
  const tempRoot = fs.mkdtempSync(path.join(tempParent, 'dsh-plugin-runtime-gate-'))
  const home = path.join(tempRoot, 'home')
  const workspacesDir = path.join(tempRoot, 'workspaces')
  const artifactsDir = path.join(tempRoot, 'artifacts')
  const packDir = path.join(tempRoot, 'pack')
  for (const dir of [home, workspacesDir, artifactsDir, packDir]) fs.mkdirSync(dir, { recursive: true })
  // DSH writes diagnostics below the temporary profile/home; never allow a plugin-controlled
  // stderr string to point the bounded reader at the user's cwd or reviewed source tree.
  const diagnosticRoots = [tempRoot, home].filter(root => typeof root === 'string' && root.length > 1).map(root => path.resolve(root))

  let mock
  let cleaned = false
  let keptTemp = false
  const checks = []
  const warnings = []
  const scenarioResults = []
  let genericRun
  let genericChecks = []
  let manifest
  let subject = fallbackSubjectFromInput(input)
  let declared = { range: null, peerRanges: null, admitted: null, source: null, exempted: false, exemption: null }
  let packed
  let companionResults = []
  let compositionAudit = null
  let sourceGitInfo = null

  async function finish() {
    if (mock !== undefined) {
      try { await mock.close() } catch { /* best effort */ }
    }
    if (options.keepTemp === true) {
      keptTemp = true
      checks.push({ id: 'cleanup', level: 'META', status: 'skip', message: 'temporary directory kept by --keep-temp' })
    } else if (!cleaned) {
      const cleanupError = await removeTempTree(tempRoot)
      if (cleanupError === undefined) {
        cleaned = true
        checks.push({ id: 'cleanup', level: 'META', status: 'pass', message: 'temporary directory removed' })
      } else {
        checks.push({ id: 'cleanup', level: 'META', status: 'fail', code: 'cleanup-failed', message: 'temporary directory could not be removed' + (cleanupError?.code ? ' (' + sanitizeDiagnostic(cleanupError.code, 64) + ')' : '') })
      }
    }
    const receiptRoots = [tempRoot, home, workspacesDir, artifactsDir, packDir, pluginDir, cwd, os.homedir()]
      .filter(root => typeof root === 'string' && root.length > 1)
      .map(root => path.resolve(root))
    const sanitizedChecks = sanitizeChecks(checks, receiptRoots)
    const highestLevel = highestLevelFromChecks(sanitizedChecks)
    const verdict = verdictFromChecks(sanitizedChecks)
    const observationsObj = genericRun === undefined ? {
      hookEventsSeen: [], hookCounts: {}, hookEntryCounts: {}, hookChainViolations: [], targetEntries: [], probeToolCount: 0, toolResultIsError: false,
      workspaceChanges: [], mockMainRequests: 0, mockAuxiliaryRequests: 0, scenarios: scenarioResults,
      companions: companionResults, composition: compositionAudit,
    } : {
      hookEventsSeen: Object.keys(genericRun.observations?.hooks ?? {}).sort(),
      hookCounts: genericRun.observations?.hooks ?? {},
      hookEntryCounts: genericRun.observations?.hookEntries ?? {},
      hookChainViolations: genericRun.observations?.chainViolations ?? [],
      targetEntries: genericChecks.find(item => item.id === 'L2.activate')?.evidence?.entries ?? [],
      probeToolCount: genericRun.toolCalls.filter(call => call.tool === 'gate_probe').length,
      toolResultIsError: genericRun.toolResults.some(result => result.status !== 'completed'),
      workspaceChanges: genericRun.workspaceChanges,
      mockMainRequests: genericRun.mockState?.mainRequests?.length ?? 0,
      mockAuxiliaryRequests: genericRun.mockState?.auxiliaryRequests ?? 0,
      scenarios: scenarioResults,
      companions: companionResults, composition: compositionAudit,
    }
    const receipt = finalizeReceipt(redactReceiptValue({
      schemaVersion: 1,
      kind: 'dsh-plugin-runtime-gate/receipt',
      runner: { name: PACKAGE_NAME, version: packageVersion(), profile: PROFILE_NAME, nodeVersion: process.version },
      environment: redactReceiptValue(environment, receiptRoots),
      subject,
      runtime: {
        dshVersion,
        platform: genericRun?.observations?.platform ?? process.platform,
        arch: genericRun?.observations?.arch ?? process.arch,
        nodeVersion: genericRun?.observations?.nodeVersion ?? null,
      },
      startedAt,
      durationMs: Date.now() - startedMs,
      declared,
      verdict,
      highestLevel,
      checks: sanitizedChecks,
      observations: observationsObj,
      warnings,
      summary: { checkCounts: summarizeChecks(sanitizedChecks), scenarioCount: scenarioResults.length, configuredScenarios: scenarioResults.length > 0 },
    }, receiptRoots))
    let registration
    if (options.register === true) {
      try {
        const stateDir = options.stateDir ?? resolveStateDir(parentEnv)
        const result = upsertReceipt(stateDir, receipt, { keepHistory: options.keepHistory ?? 50 })
        registration = { stateDir, receiptCount: result.registry.receipts.length, warnings: result.warnings }
      } catch (error) {
        registration = { error: sanitizeDiagnostic(error instanceof Error ? error.message : String(error), 300) }
      }
    }
    return {
      receipt,
      artifacts: {
        keptTempDir: keptTemp ? tempRoot : null,
        stateDir: registration?.stateDir ?? null,
        tempRemoved: cleaned,
      },
      registration,
    }
  }

  try {
    try {
      packed = await packPlugin(input, { tempDir: packDir, installed: options.installed === true, ignoreScripts: options.ignoreScripts === true, env: parentEnv, timeoutMs })
    } catch (error) {
      packFailureReceipt({ options, error, startedAt, startedMs, checks, finish })
      return await finish()
    }

    manifest = packed.manifest
    ensureTarball(packed, packDir)
    sourceGitInfo = packed.sourceType === 'local-dir' ? await readSourceGit(pluginDir, parentEnv) : null
    declared = buildDeclared(manifest)
    subject = {
      name: manifest.name,
      version: manifest.version,
      enginesDsh: declared.range,
      peerRanges: declared.peerRanges,
      tarballSha512: packed.tarballSha512,
      filesSha256: packed.filesSha256,
      fileCount: packed.fileCount,
      manifestKind: packed.manifestKind,
      sourceType: packed.sourceType,
      packedBy: packed.packedBy,
      sourceGit: sourceGitInfo,
      upgradeFrom: null,
    }
    checks.push({
      id: 'L0.manifest',
      level: 'L0',
      status: 'pass',
      message: 'packed artifact manifest read; DSH install applies the official compatibility check',
      evidence: { name: manifest.name, version: manifest.version, manifestKind: packed.manifestKind, fileCount: packed.fileCount },
    })
    const expectationChecks = evaluateArtifactExpectations({ packed, gitInfo: sourceGitInfo, options })
    checks.push(...expectationChecks)
    if (expectationChecks.some(item => item.status === 'fail')) {
      checks.push(...emptyChecksSkip('L1', 'artifact identity check failed', ['L1.install']))
      checks.push(...emptyChecksSkip('L2', 'artifact identity check failed', ['L2.activate']))
      checks.push(...emptyChecksSkip('L3', 'artifact identity check failed', ['L3.loop', 'L3.probe-tool', 'L3.fs-chain', 'L3.hook-chain', 'L3.lifecycle', 'L3.workspace', 'L3.runtime-errors']))
      checks.push(...emptyChecksSkip('L4', 'artifact identity check failed', ['L4.scenarios']))
      if (options.full === true) checks.push(...emptyChecksSkip('L5', 'artifact identity check failed', ['L5.uninstall']))
      return await finish()
    }
    log('packed ' + manifest.name + '@' + manifest.version + ' (' + packed.fileCount + ' files)')
    await applyPnpmPolicy({ runtime, parentEnv, home, cwd: tempRoot, timeoutMs: installTimeoutMs, pnpmEnv, policy: pnpmPolicy, log })

    let upgradeInfo = null
    if (options.upgradeFrom !== undefined && options.upgradeFrom !== null && String(options.upgradeFrom).trim() !== '') {
      log('packing previous version for upgrade verification...')
      let oldPacked
      try {
        oldPacked = await packAuxiliary(String(options.upgradeFrom), { packDir, label: 'upgrade-from', parentEnv, ignoreScripts: options.ignoreScripts === true, timeoutMs })
      } catch (error) {
        checks.push({ id: 'L1.upgrade-from', level: 'L1', status: 'fail', code: 'upgrade-from-pack-failed', message: sanitizeDiagnostic(error instanceof Error ? error.message : String(error), MAX_RECEIPT_TEXT) })
        checks.push(...emptyChecksSkip('L1', 'upgrade-from artifact could not be packed', ['L1.install']))
        checks.push(...emptyChecksSkip('L2', 'upgrade-from artifact could not be packed', ['L2.activate']))
        checks.push(...emptyChecksSkip('L3', 'upgrade-from artifact could not be packed', ['L3.loop', 'L3.probe-tool', 'L3.fs-chain', 'L3.hook-chain', 'L3.lifecycle', 'L3.workspace', 'L3.runtime-errors']))
        checks.push(...emptyChecksSkip('L4', 'upgrade-from artifact could not be packed', ['L4.scenarios']))
        if (options.full === true) checks.push(...emptyChecksSkip('L5', 'upgrade-from artifact could not be packed', ['L5.uninstall']))
        return await finish()
      }
      if (oldPacked.manifest.name !== manifest.name) {
        checks.push({ id: 'L1.upgrade-from', level: 'L1', status: 'fail', code: 'upgrade-name-mismatch', message: 'upgrade-from package is ' + oldPacked.manifest.name + ', not ' + manifest.name })
        checks.push(...emptyChecksSkip('L1', 'upgrade-from package name differs', ['L1.install']))
        checks.push(...emptyChecksSkip('L2', 'upgrade-from package name differs', ['L2.activate']))
        checks.push(...emptyChecksSkip('L3', 'upgrade-from package name differs', ['L3.loop', 'L3.probe-tool', 'L3.fs-chain', 'L3.hook-chain', 'L3.lifecycle', 'L3.workspace', 'L3.runtime-errors']))
        checks.push(...emptyChecksSkip('L4', 'upgrade-from package name differs', ['L4.scenarios']))
        if (options.full === true) checks.push(...emptyChecksSkip('L5', 'upgrade-from package name differs', ['L5.uninstall']))
        return await finish()
      }
      log('installing previous version ' + oldPacked.manifest.name + '@' + oldPacked.manifest.version + ' into isolated profile...')
      const oldInstall = await installWithExemption({ runtime, packed: oldPacked, parentEnv, home, cwd: tempRoot, timeoutMs: installTimeoutMs, pnpmEnv, allowVersion: options.allowVersion === true, log })
      if (!oldInstall.ok) {
        const oldResult = oldInstall.result
        checks.push({ id: 'L1.upgrade-from', level: 'L1', status: 'fail', code: oldInstall.compat && !oldInstall.exemptionResult ? 'declared-incompatible' : 'upgrade-from-failed', message: sanitizeDiagnostic(oldResult.timedOut ? 'upgrade-from install timed out' : (oldResult.stderr || oldResult.stdout || oldResult.error || 'previous version install failed'), MAX_RECEIPT_TEXT), evidence: { exitCode: oldResult.code, timedOut: oldResult.timedOut, compat: oldInstall.compat } })
        checks.push(...emptyChecksSkip('L1', 'previous version install failed', ['L1.install']))
        checks.push(...emptyChecksSkip('L2', 'previous version install failed', ['L2.activate']))
        checks.push(...emptyChecksSkip('L3', 'previous version install failed', ['L3.loop', 'L3.probe-tool', 'L3.fs-chain', 'L3.hook-chain', 'L3.lifecycle', 'L3.workspace', 'L3.runtime-errors']))
        checks.push(...emptyChecksSkip('L4', 'previous version install failed', ['L4.scenarios']))
        if (options.full === true) checks.push(...emptyChecksSkip('L5', 'previous version install failed', ['L5.uninstall']))
        return await finish()
      }
      let oldProfileManifest
      try { oldProfileManifest = readJson(path.join(home, 'profiles', PROFILE_NAME, 'package.json')) } catch { oldProfileManifest = undefined }
      if (oldPacked.manifest.dsh?.bundle !== undefined) {
        const oldBundles = Array.isArray(oldProfileManifest?.dsh?.profile?.bundles) ? oldProfileManifest.dsh.profile.bundles : []
        if (!oldBundles.includes(oldPacked.manifest.name)) {
          checks.push({ id: 'L1.upgrade-from', level: 'L1', status: 'fail', code: 'upgrade-from-bundle-not-selected', message: 'previous version installed but its bundle was not selected; upgrade baseline is invalid', evidence: { bundles: oldBundles } })
          checks.push(...emptyChecksSkip('L1', 'upgrade baseline invalid', ['L1.install']))
          checks.push(...emptyChecksSkip('L2', 'upgrade baseline invalid', ['L2.activate']))
          checks.push(...emptyChecksSkip('L3', 'upgrade baseline invalid', ['L3.loop', 'L3.probe-tool', 'L3.fs-chain', 'L3.hook-chain', 'L3.lifecycle', 'L3.workspace', 'L3.runtime-errors']))
          checks.push(...emptyChecksSkip('L4', 'upgrade baseline invalid', ['L4.scenarios']))
          if (options.full === true) checks.push(...emptyChecksSkip('L5', 'upgrade baseline invalid', ['L5.uninstall']))
          return await finish()
        }
      }
      upgradeInfo = {
        name: oldPacked.manifest.name,
        version: oldPacked.manifest.version,
        tarballSha512: oldPacked.tarballSha512,
        filesSha256: oldPacked.filesSha256,
        manifestKind: oldPacked.manifestKind,
        admitted: oldInstall.exemptionGranted ? false : true,
        exempted: oldInstall.exemptionGranted === true,
      }
      subject.upgradeFrom = upgradeInfo
      checks.push({ id: 'L1.upgrade-from', level: 'L1', status: 'pass', message: 'previous version installed as the upgrade baseline', evidence: { ...upgradeInfo, durationMs: oldInstall.result.durationMs } })
    }

    log('installing into isolated DSH profile...')
    const targetInstall = await installWithExemption({ runtime, packed, parentEnv, home, cwd: tempRoot, timeoutMs: installTimeoutMs, pnpmEnv, allowVersion: options.allowVersion === true, log })
    declared.exempted = targetInstall.exemptionGranted === true
    declared.exemption = targetInstall.exemptionGranted === true ? 'temp-exact-version' : null
    declared.source = 'dsh-install'
    if (targetInstall.ok) declared.admitted = targetInstall.exemptionGranted ? false : true
    else if (targetInstall.compat) declared.admitted = false
    if (!targetInstall.ok) {
      const targetResult = targetInstall.result
      const combined = String(targetResult.stdout ?? '') + '\n' + String(targetResult.stderr ?? '') + '\n' + String(targetResult.error ?? '')
      const buildBlocked = isBuildScriptBlocked(combined)
      const grantFailed = targetInstall.compat && targetInstall.exemptionResult !== null && !targetInstall.exemptionGranted
      const diagnostics = diagnosticsForResult(targetResult, { timeoutMs: installTimeoutMs, roots: diagnosticRoots })
      const code = targetInstall.compat
        ? (grantFailed ? 'compatibility-exemption-failed' : targetInstall.exemptionGranted ? (targetResult.timedOut ? 'install-timeout' : 'install-failed') : 'declared-incompatible')
        : buildBlocked ? 'build-script-blocked' : targetResult.timedOut ? 'install-timeout' : 'install-failed'
      const defaultPolicyBlocked = buildBlocked && !targetInstall.compat && pnpmPolicy.source === 'isolated-default'
      const timeoutUnknown = targetResult.timedOut === true
      const networkUnknown = !targetInstall.compat && !buildBlocked && !timeoutUnknown && isNetworkDiagnosticCode(diagnostics?.code)
      const status = defaultPolicyBlocked || timeoutUnknown || networkUnknown ? 'inconclusive' : 'fail'
      const message = defaultPolicyBlocked
        ? 'install blocked by isolated default pnpm build policy: ' + (diagnostics?.excerpt || 'build scripts were not approved') + '; rerun with --strict-dep-builds/--allow-build/--ignore-build to reproduce a profile policy'
        : formatInstallFailureMessage({ action: 'dsh plugin add', timedOut: targetResult.timedOut, timeoutMs: installTimeoutMs, diagnostics, fallback: sanitizeDiagnostic(targetResult.error || 'dsh plugin add failed', MAX_RECEIPT_TEXT) })
      const evidence = { exitCode: targetResult.code, timedOut: targetResult.timedOut, durationMs: targetResult.durationMs, timeoutMs: installTimeoutMs, admitted: declared.admitted, exempted: declared.exempted, exemption: declared.exemption }
      if (diagnostics !== undefined) evidence.diagnostics = diagnostics
      checks.push({
        id: 'L1.install',
        level: 'L1',
        status,
        code,
        message: sanitizeDiagnostic(message, MAX_RECEIPT_TEXT),
        evidence,
      })
      if (defaultPolicyBlocked) warnings.push('build-script-blocked under the isolated default pnpm policy is not plugin compatibility evidence; provide --strict-dep-builds/--allow-build/--ignore-build to reproduce a profile policy')
      if (timeoutUnknown) warnings.push('dependency installation timed out after ' + Math.round(installTimeoutMs / 1000) + 's; no compatibility verdict was reached')
      if (networkUnknown) warnings.push('dependency installation failed with an environment/network diagnostic code (' + diagnostics.code + '); verify cache and registry connectivity before treating this as a plugin failure')
      checks.push(...emptyChecksSkip('L2', 'install did not succeed', ['L2.activate']))
      checks.push(...emptyChecksSkip('L3', 'install did not succeed', ['L3.loop', 'L3.probe-tool', 'L3.fs-chain', 'L3.hook-chain', 'L3.lifecycle', 'L3.workspace', 'L3.runtime-errors']))
      checks.push(...emptyChecksSkip('L4', 'install did not succeed', ['L4.scenarios']))
      if (options.full === true) checks.push(...emptyChecksSkip('L5', 'install did not succeed', ['L5.uninstall']))
      return await finish()
    }

    subject.enginesDsh = declared.range
    subject.peerRanges = declared.peerRanges
    if (targetInstall.exemptionGranted) {
      warnings.push('temporary exact-version exemption granted only inside the temporary profile; declared range rejects DSH ' + dshVersion)
    }
    const profileManifestPath = path.join(home, 'profiles', PROFILE_NAME, 'package.json')
    let profileManifest
    try { profileManifest = readJson(profileManifestPath) } catch { profileManifest = undefined }
    if (manifest.dsh?.bundle !== undefined) {
      const bundles = Array.isArray(profileManifest?.dsh?.profile?.bundles) ? profileManifest.dsh.profile.bundles : []
      if (!bundles.includes(manifest.name)) {
        const platforms = Array.isArray(manifest.dsh?.bundle?.platforms) ? manifest.dsh.bundle.platforms : null
        const code = platforms !== null && !platforms.includes(process.platform) ? 'unsupported-platform' : upgradeInfo !== null ? 'upgrade-bundle-dropped' : 'bundle-not-selected'
        checks.push({ id: 'L1.install', level: 'L1', status: 'fail', code, message: upgradeInfo !== null && code === 'upgrade-bundle-dropped' ? 'DSH installed the new version but removed its bundle row from dsh.profile.bundles during upgrade' : 'DSH installed the package but did not select its bundle in the temporary profile', evidence: { bundles, upgradeFrom: upgradeInfo?.version ?? null } })
        checks.push(...emptyChecksSkip('L2', 'bundle was not selected', ['L2.activate']))
        checks.push(...emptyChecksSkip('L3', 'bundle was not selected', ['L3.loop', 'L3.probe-tool', 'L3.fs-chain', 'L3.hook-chain', 'L3.lifecycle', 'L3.workspace', 'L3.runtime-errors']))
        checks.push(...emptyChecksSkip('L4', 'bundle was not selected', ['L4.scenarios']))
        if (options.full === true) checks.push(...emptyChecksSkip('L5', 'bundle was not selected', ['L5.uninstall']))
        return await finish()
      }
    }
    if (profileManifest?.dependencies !== undefined && profileManifest.dependencies[manifest.name] === undefined) {
      warnings.push('profile package.json has no direct dependency record for ' + manifest.name)
    }
    const installedVersion = installedPackageVersion(home, manifest.name)
    if (installedVersion !== undefined && installedVersion !== manifest.version) {
      checks.push({ id: 'L1.install', level: 'L1', status: 'fail', code: 'installed-version-mismatch', message: 'profile resolves ' + manifest.name + '@' + installedVersion + ' but the verified artifact is ' + manifest.version, evidence: { expected: manifest.version, actual: installedVersion, upgradeFrom: upgradeInfo?.version ?? null } })
      checks.push(...emptyChecksSkip('L2', 'installed version mismatch', ['L2.activate']))
      checks.push(...emptyChecksSkip('L3', 'installed version mismatch', ['L3.loop', 'L3.probe-tool', 'L3.fs-chain', 'L3.hook-chain', 'L3.lifecycle', 'L3.workspace', 'L3.runtime-errors']))
      checks.push(...emptyChecksSkip('L4', 'installed version mismatch', ['L4.scenarios']))
      if (options.full === true) checks.push(...emptyChecksSkip('L5', 'installed version mismatch', ['L5.uninstall']))
      return await finish()
    }
    if (installedVersion === undefined) warnings.push('could not read installed package.json for ' + manifest.name + ' to confirm installed version')
    checks.push({
      id: 'L1.install',
      level: 'L1',
      status: 'pass',
      message: targetInstall.exemptionGranted ? 'installed in isolated temporary headless profile with a temporary exact-version exemption' : 'installed in isolated temporary headless profile',
      evidence: { durationMs: targetInstall.result.durationMs, exitCode: 0, fileCount: packed.fileCount, tarballSha512: packed.tarballSha512, filesSha256: packed.filesSha256, admitted: declared.admitted, exempted: declared.exempted, installedVersion: installedVersion ?? null, upgradeFrom: upgradeInfo?.version ?? null },
    })

    // Companion plugins (--with) are installed into the same temporary profile before composition audit.
    const companionInputs = Array.isArray(options.companions) ? options.companions.filter(item => typeof item === 'string' && item.trim() !== '') : []
    const companionArtifacts = []
    for (let index = 0; index < companionInputs.length; index++) {
      let companionPacked
      try {
        companionPacked = await packAuxiliary(companionInputs[index], { packDir, label: 'companion-' + (index + 1), parentEnv, ignoreScripts: options.ignoreScripts === true, timeoutMs })
      } catch (error) {
        checks.push({ id: 'L1.companions', level: 'L1', status: 'fail', code: 'companion-pack-failed', message: sanitizeDiagnostic(error instanceof Error ? error.message : String(error), MAX_RECEIPT_TEXT) })
        checks.push(...emptyChecksSkip('L2', 'companion packing failed', ['L2.activate']))
        checks.push(...emptyChecksSkip('L3', 'companion packing failed', ['L3.loop', 'L3.probe-tool', 'L3.fs-chain', 'L3.hook-chain', 'L3.lifecycle', 'L3.workspace', 'L3.runtime-errors']))
        checks.push(...emptyChecksSkip('L4', 'companion packing failed', ['L4.scenarios']))
        if (options.full === true) checks.push(...emptyChecksSkip('L5', 'companion packing failed', ['L5.uninstall']))
        return await finish()
      }
      if (companionPacked.manifest.name === manifest.name) {
        checks.push({ id: 'L1.companions', level: 'L1', status: 'fail', code: 'companion-name-conflict', message: 'companion package has the same name as the target: ' + companionPacked.manifest.name })
        checks.push(...emptyChecksSkip('L2', 'companion name conflict', ['L2.activate']))
        checks.push(...emptyChecksSkip('L3', 'companion name conflict', ['L3.loop', 'L3.probe-tool', 'L3.fs-chain', 'L3.hook-chain', 'L3.lifecycle', 'L3.workspace', 'L3.runtime-errors']))
        checks.push(...emptyChecksSkip('L4', 'companion name conflict', ['L4.scenarios']))
        if (options.full === true) checks.push(...emptyChecksSkip('L5', 'companion name conflict', ['L5.uninstall']))
        return await finish()
      }
      log('installing companion ' + companionPacked.manifest.name + '@' + companionPacked.manifest.version + '...')
      const companionInstall = await installWithExemption({ runtime, packed: companionPacked, parentEnv, home, cwd: tempRoot, timeoutMs: installTimeoutMs, pnpmEnv, allowVersion: options.allowVersion === true, log })
      if (!companionInstall.ok) {
        const cr = companionInstall.result
        checks.push({ id: 'L1.companions', level: 'L1', status: 'fail', code: companionInstall.compat ? 'companion-declared-incompatible' : 'companion-install-failed', message: sanitizeDiagnostic(cr.stderr || cr.stdout || cr.error || 'companion install failed', MAX_RECEIPT_TEXT), evidence: { name: companionPacked.manifest.name, version: companionPacked.manifest.version, compat: companionInstall.compat } })
        checks.push(...emptyChecksSkip('L2', 'companion install failed', ['L2.activate']))
        checks.push(...emptyChecksSkip('L3', 'companion install failed', ['L3.loop', 'L3.probe-tool', 'L3.fs-chain', 'L3.hook-chain', 'L3.lifecycle', 'L3.workspace', 'L3.runtime-errors']))
        checks.push(...emptyChecksSkip('L4', 'companion install failed', ['L4.scenarios']))
        if (options.full === true) checks.push(...emptyChecksSkip('L5', 'companion install failed', ['L5.uninstall']))
        return await finish()
      }
      let compManifest
      try { compManifest = readJson(profileManifestPath) } catch { compManifest = undefined }
      if (companionPacked.manifest.dsh?.bundle !== undefined) {
        const compBundles = Array.isArray(compManifest?.dsh?.profile?.bundles) ? compManifest.dsh.profile.bundles : []
        if (!compBundles.includes(companionPacked.manifest.name)) {
          checks.push({ id: 'L1.companions', level: 'L1', status: 'fail', code: 'companion-bundle-not-selected', message: 'companion installed but its bundle was not selected: ' + companionPacked.manifest.name, evidence: { bundles: compBundles } })
          checks.push(...emptyChecksSkip('L2', 'companion bundle not selected', ['L2.activate']))
          checks.push(...emptyChecksSkip('L3', 'companion bundle not selected', ['L3.loop', 'L3.probe-tool', 'L3.fs-chain', 'L3.hook-chain', 'L3.lifecycle', 'L3.workspace', 'L3.runtime-errors']))
          checks.push(...emptyChecksSkip('L4', 'companion bundle not selected', ['L4.scenarios']))
          if (options.full === true) checks.push(...emptyChecksSkip('L5', 'companion bundle not selected', ['L5.uninstall']))
          return await finish()
        }
      }
      const companionPlain = companionPacked.manifest.dsh?.bundle === undefined
      const companionClientOnly = companionPacked.manifest.dsh?.client !== undefined && companionPlain
      companionResults.push({
        name: companionPacked.manifest.name,
        version: companionPacked.manifest.version,
        manifestKind: companionPacked.manifestKind,
        plain: companionPlain,
        clientOnly: companionClientOnly,
        tarballSha512: companionPacked.tarballSha512,
        filesSha256: companionPacked.filesSha256,
        admitted: companionInstall.exemptionGranted ? false : true,
        exempted: companionInstall.exemptionGranted === true,
        entryActive: null,
        activeEntries: 0,
      })
      companionArtifacts.push({ name: companionPacked.manifest.name, role: 'companion', manifest: companionPacked.manifest, entries: companionPacked.entries })
      if (companionInstall.exemptionGranted) warnings.push('temporary exact-version exemption granted for companion ' + companionPacked.manifest.name + '@' + companionPacked.manifest.version)
    }
    if (companionInputs.length > 0) {
      checks.push({ id: 'L1.companions', level: 'L1', status: 'pass', message: 'installed ' + companionResults.length + ' companion plugin(s) into the temporary profile', evidence: { companions: companionResults.map(item => ({ name: item.name, version: item.version, plain: item.plain, exempted: item.exempted })) } })
    }

    compositionAudit = auditComposition([{ name: manifest.name, role: 'target', manifest, entries: packed.entries }, ...companionArtifacts])

    const compositionFailed = compositionAudit.duplicateInsertIds.length > 0 || compositionAudit.crossPluginOverrides.length > 0
    for (const warning of compositionAudit.warnings) warnings.push(warning)
    checks.push({
      id: 'L1.composition',
      level: 'L1',
      status: compositionFailed ? 'fail' : 'pass',
      code: compositionFailed ? (compositionAudit.duplicateInsertIds.length > 0 ? 'duplicate-insert-id' : 'cross-plugin-config-override') : undefined,
      message: compositionFailed ? 'bundle patch composition conflict: ' + (compositionAudit.duplicateInsertIds.length > 0 ? 'duplicate insert ids ' + compositionAudit.duplicateInsertIds.map(item => item.id).join(', ') : 'cross-plugin overrides ' + compositionAudit.crossPluginOverrides.map(item => item.plugin + '->' + item.id).join(', ')) : (compositionAudit.externalOverrides.length + compositionAudit.selfOverrides.length > 0 ? 'bundle patch composition has override warnings only; no duplicate insert ids or cross-plugin overrides' : 'bundle patch composition has no duplicate insert ids or cross-plugin overrides'),
      evidence: { plugins: compositionAudit.plugins, duplicateInsertIds: compositionAudit.duplicateInsertIds, crossPluginOverrides: compositionAudit.crossPluginOverrides, externalOverrides: compositionAudit.externalOverrides },
    })
    if (compositionFailed) {
      checks.push(...emptyChecksSkip('L2', 'composition conflict', ['L2.activate']))
      checks.push(...emptyChecksSkip('L3', 'composition conflict', ['L3.loop', 'L3.probe-tool', 'L3.fs-chain', 'L3.hook-chain', 'L3.lifecycle', 'L3.workspace', 'L3.runtime-errors']))
      checks.push(...emptyChecksSkip('L4', 'composition conflict', ['L4.scenarios']))
      if (options.full === true) checks.push(...emptyChecksSkip('L5', 'composition conflict', ['L5.uninstall']))
      return await finish()
    }
    const probePath = path.join(packDir, 'dsh-runtime-gate-probe.tgz')
    fs.writeFileSync(probePath, createProbeTarball())
    const probeInstall = await runPluginManager(runtime, ['add', probePath], { parentEnv, home, cwd: tempRoot, timeoutMs: installTimeoutMs, pnpmEnv })
    if (!probeInstall.ok) {
      checks.push({ id: 'L1.probe-install', level: 'L1', status: 'fail', code: 'probe-install-failed', message: sanitizeDiagnostic(probeInstall.stderr || probeInstall.stdout || 'probe package install failed', MAX_RECEIPT_TEXT) })
      checks.push(...emptyChecksSkip('L2', 'probe install failed', ['L2.activate']))
      checks.push(...emptyChecksSkip('L3', 'probe install failed', ['L3.loop', 'L3.probe-tool', 'L3.fs-chain', 'L3.hook-chain', 'L3.lifecycle', 'L3.workspace', 'L3.runtime-errors']))
      checks.push(...emptyChecksSkip('L4', 'probe install failed', ['L4.scenarios']))
      if (options.full === true) checks.push(...emptyChecksSkip('L5', 'probe install failed', ['L5.uninstall']))
      return await finish()
    }
    checks.push({ id: 'L1.probe-install', level: 'L1', status: 'pass', message: 'runtime-gate probe package installed as a plain dependency', evidence: { durationMs: probeInstall.durationMs } })

    const overlays = writeOverlays(artifactsDir, { targetName: manifest.name, plainTarget: manifest.dsh?.bundle === undefined, plainCompanions: companionResults.filter(item => item.plain).map(item => item.name), hostServices })
    let scenarioConfig
    let scenarioConfigError
    try {
      let configFile = options.configPath
      if (configFile !== undefined) configFile = path.resolve(String(configFile))
      else {
        if (pluginDir !== undefined) configFile = findScenarioConfig(pluginDir)
        if (configFile === undefined) configFile = extractScenarioConfigFromTarball(packed, path.join(packDir, 'scenario-source'))
      }
      if (configFile !== undefined) {
        const loaded = readScenarioConfig(configFile)
        if (loaded.profilePatch !== undefined) loaded.profilePatch = sanitizeProfilePatchCopy(loaded.profilePatch, artifactsDir)
        scenarioConfig = loaded
      }
      if (scenarioConfig !== undefined) {
        for (const pattern of scenarioConfig.activationWorkspaceChanges ?? []) {
          if (/^[\\/?*\s]+$/.test(pattern)) warnings.push('broad activationWorkspaceChanges glob weakens the generic L3 workspace check: ' + pattern)
        }
      }
    } catch (error) {
      scenarioConfigError = error instanceof ScenarioConfigError ? error.message : (error instanceof Error ? error.message : String(error))
    }
    const baseOverlayPaths = overlays.hostServicesPath === undefined ? [overlays.mainPath] : [overlays.hostServicesPath, overlays.mainPath]
    const scenarioOverlayPaths = scenarioConfig?.profilePatch === undefined ? baseOverlayPaths : [...baseOverlayPaths, scenarioConfig.profilePatch]

    mock = await startMockLlmServer()

    const smokeWorkspace = path.join(workspacesDir, 'smoke')
    fs.mkdirSync(smokeWorkspace, { recursive: true })
    const smokeObs = path.join(artifactsDir, 'observations-smoke.json')
    mock.setScript([
      { kind: 'tool', tool: 'write', input: { file_path: GENERIC_FS_PROBE_FILE, content: 'runtime-gate\n' } },
      { kind: 'tool', tool: 'edit', input: { file_path: GENERIC_FS_PROBE_FILE, old_string: 'runtime-gate', new_string: 'runtime-gate-edited' } },
      { kind: 'tool', tool: 'gate_probe', input: { marker: GENERIC_PROBE_MARKER } },
      { kind: 'text', text: 'Runtime Gate probe completed.' },
    ])
    log('running generic headless agent loop (write/edit + probe)...')
    genericRun = await runHeadless({
      runtime, parentEnv, home, workspace: smokeWorkspace, overlayPaths: scenarioOverlayPaths,
      prompt: 'Use the write tool to create "' + GENERIC_FS_PROBE_FILE + '" with content "runtime-gate", edit that file with old_string "runtime-gate" and new_string "runtime-gate-edited", then call gate_probe once with marker "' + GENERIC_PROBE_MARKER + '" and reply briefly. This is an automated runtime verification run.',
      timeoutMs, mock, obsPath: smokeObs,
    })
    for (const companion of companionResults) {
      const entries = targetEntries(genericRun.observations, companion.name)
      companion.activeEntries = entries.filter(entry => entry.disabled !== true && entry.state === 2).length
      companion.entryActive = companion.clientOnly ? null : companion.activeEntries > 0
    }
    genericChecks = evaluateGenericGate({
      run: genericRun, observations: genericRun.observations, manifest, targetName: manifest.name,
      allowedWorkspaceChanges: scenarioConfig?.activationWorkspaceChanges ?? [],
      companions: companionResults.map(item => ({ name: item.name, clientOnly: item.clientOnly })),
    })
    const activationCheck = genericChecks.find(item => item.id === 'L2.activate')
    if (activationCheck !== undefined && activationCheck.code === 'env-service-missing') {
      if (hostServices === 'none') {
        activationCheck.message += '; opt-in --host-services web composes official webServer, connection and workspaceFiles providers in the temporary profile'
        warnings.push('target activation stopped at env-service-missing with default headless composition; --host-services web may widen coverage using real DSH host providers')
      } else {
        activationCheck.message += '; host-services=web was enabled but did not compose every required service'
      }
    }
    if (activationCheck !== undefined && activationCheck.status !== 'pass') {
      genericChecks = genericChecks.map(item => {
        if (item.level !== 'L3') return item
        const skipped = { id: item.id, level: item.level, status: 'skip', message: 'not claimed because target activation was ' + activationCheck.status + (activationCheck.code ? ' (' + activationCheck.code + ')' : '') }
        return skipped
      })
    }
    checks.push(...genericChecks)
    if (activationCheck === undefined || activationCheck.status !== 'pass') {
      checks.push(...emptyChecksSkip('L4', 'target did not activate', ['L4.scenarios']))
      if (options.full === true) checks.push(...emptyChecksSkip('L5', 'target did not activate', ['L5.uninstall']))
      return await finish()
    }

    if (scenarioConfigError !== undefined) {
      checks.push({ id: 'L4.config', level: 'L4', status: 'fail', code: 'scenario-config-invalid', message: sanitizeDiagnostic(scenarioConfigError, MAX_RECEIPT_TEXT) })
    } else if (scenarioConfig === undefined) {
      checks.push({ id: 'L4.scenarios', level: 'L4', status: 'skip', message: 'no dsh-plugin-runtime-gate.config.json was supplied' })
    } else {
      const scenarioTimeout = scenarioConfig.timeoutSec !== undefined ? scenarioConfig.timeoutSec * 1000 : timeoutMs
      for (let index = 0; index < scenarioConfig.scenarios.length; index++) {
        const scenario = scenarioConfig.scenarios[index]
        const workspace = path.join(workspacesDir, 'scenario-' + (index + 1))
        fs.mkdirSync(workspace, { recursive: true })
        const obsPath = path.join(artifactsDir, 'observations-scenario-' + (index + 1) + '.json')
        mock.setScript(scenario.llm)
        log('running scenario ' + scenario.name + '...')
        const run = await runHeadless({
          runtime, parentEnv, home, workspace, overlayPaths: scenarioOverlayPaths,
          prompt: scenario.prompt, timeoutMs: scenarioTimeout, mock, obsPath,
        })
        const scenarioChecks = evaluateScenario({ scenario, run, observations: run.observations, mockState: run.mockState })
        checks.push(...scenarioChecks)
        scenarioResults.push({
          name: scenario.name,
          status: scenarioChecks.every(item => item.status === 'pass') ? 'pass' : 'fail',
          toolCalls: run.toolCalls.length,
          workspaceChanges: run.workspaceChanges.length,
        })
      }
    }

    if (options.full === true) {
      log('checking clean uninstall...')
      const removeResult = await runPluginManager(runtime, ['remove', manifest.name], { parentEnv, home, cwd: tempRoot, timeoutMs: installTimeoutMs, pnpmEnv })
      if (!removeResult.ok) {
        checks.push({ id: 'L5.uninstall', level: 'L5', status: 'fail', code: 'uninstall-failed', message: sanitizeDiagnostic(removeResult.stderr || removeResult.stdout || 'dsh plugin remove failed', MAX_RECEIPT_TEXT) })
      } else {
        let afterRemove
        try { afterRemove = readJson(profileManifestPath) } catch { afterRemove = undefined }
        const dependencyRemoved = afterRemove?.dependencies === undefined || afterRemove.dependencies[manifest.name] === undefined
        const bundleRemoved = manifest.dsh?.bundle === undefined || !(Array.isArray(afterRemove?.dsh?.profile?.bundles) && afterRemove.dsh.profile.bundles.includes(manifest.name))
        const manifestClean = dependencyRemoved && bundleRemoved
        const dependencyCheck = { id: 'L5.dependency-removed', level: 'L5', status: manifestClean ? 'pass' : 'fail', message: manifestClean ? 'profile manifest no longer references the target plugin' : 'profile manifest still references the target plugin after remove', evidence: { dependencyRemoved, bundleRemoved } }
        if (!manifestClean) dependencyCheck.code = 'uninstall-failed'
        checks.push(dependencyCheck)
        const uninstallWorkspace = path.join(workspacesDir, 'uninstall')
        fs.mkdirSync(uninstallWorkspace, { recursive: true })
        const uninstallObs = path.join(artifactsDir, 'observations-uninstall.json')
        mock.setScript([{ kind: 'text', text: 'Runtime Gate uninstall check ok.' }])
        const uninstallRun = await runHeadless({
          runtime, parentEnv, home, workspace: uninstallWorkspace, overlayPaths: [overlays.probeOnlyPath],
          prompt: 'Reply with a short confirmation.', timeoutMs, mock, obsPath: uninstallObs,
        })
        checks.push(...evaluateUninstall({ run: uninstallRun, observations: uninstallRun.observations, targetName: manifest.name }))
      }
    } else {
      checks.push({ id: 'L5.uninstall', level: 'L5', status: 'skip', message: '--full not requested' })
    }
    return await finish()
  } catch (error) {
    if (mock !== undefined) { try { await mock.close() } catch {} }
    if (!keptTemp) { await removeTempTree(tempRoot) }
    throw error
  }
}

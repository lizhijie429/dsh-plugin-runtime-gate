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
import { redactDiagnosticPaths, runProcess, sanitizeDiagnostic, sanitizeText } from './process.mjs'
import { packPlugin, readDirectoryManifest } from './pack.mjs'
import { createProbeTarball } from './probe-package.mjs'
import { startMockLlmServer } from './mock-llm.mjs'
import { PACKAGE_NAME, PROBE_ID, packageVersion } from './version.mjs'
import { ScenarioConfigError, findScenarioConfig, readScenarioConfig } from './scenario.mjs'
import {
  GENERIC_PROBE_MARKER,
  diffSnapshots,
  evaluateGenericGate,
  evaluateScenario,
  evaluateUninstall,
  parseHeadlessEvents,
  summarizeRunEvents,
  snapshotDirectory,
} from './assertions.mjs'
import { finalizeReceipt, summarizeChecks } from './receipt.mjs'
import { resolveStateDir, upsertReceipt } from './registry.mjs'

const PROFILE_NAME = 'headless'
const DEFAULT_TIMEOUT_MS = 180000
const MAX_RECEIPT_TEXT = 800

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

function writeOverlays(dir, { targetName, plainTarget }) {
  const rows = [
    '    - id: runtime-gate-probe',
    '      name: ' + yamlSingle('dsh-runtime-gate-probe'),
  ]
  if (plainTarget) {
    rows.push('    - id: runtime-gate-target', '      name: ' + yamlSingle(targetName))
  }
  const mainPath = path.join(dir, 'profile-overlay.yml')
  fs.writeFileSync(mainPath, '- insert:\n' + rows.join('\n') + '\n', 'utf8')
  const probeOnlyPath = path.join(dir, 'profile-overlay-probe-only.yml')
  fs.writeFileSync(probeOnlyPath, '- insert:\n    - id: runtime-gate-probe\n      name: ' + yamlSingle('dsh-runtime-gate-probe') + '\n', 'utf8')
  return { mainPath, probeOnlyPath }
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

function pluginCommandEnv(parentEnv, home) {
  return dshBaseEnv(parentEnv, { DSH_HOME: home })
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

async function runPluginManager(runtime, args, { parentEnv, home, cwd, timeoutMs }) {
  let result
  for (let attempt = 1; attempt <= 2; attempt++) {
    result = await runRuntime(runtime, ['plugin', '--profile', PROFILE_NAME, ...args], {
      env: pluginCommandEnv(parentEnv, home),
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
function redactReceiptValue(value) {
  if (typeof value === 'string') return redactDiagnosticPaths(value)
  if (Array.isArray(value)) return value.map(redactReceiptValue)
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) out[key] = redactReceiptValue(item)
    return out
  }
  return value
}

function sanitizeChecks(checks) {
  return checks.map(item => {
    const copy = { ...item }
    if (typeof copy.message === 'string') copy.message = sanitizeText(sanitizeDiagnostic(copy.message, MAX_RECEIPT_TEXT), MAX_RECEIPT_TEXT)
    return redactReceiptValue(copy)
  })
}

function buildDeclared(manifest) {
  const engines = manifest !== null && typeof manifest.engines === 'object' && !Array.isArray(manifest.engines) ? manifest.engines : {}
  const range = typeof engines.dsh === 'string' ? engines.dsh : null
  let peerRanges = null
  if (manifest !== null && typeof manifest.peerDependencies === 'object' && manifest.peerDependencies !== null && !Array.isArray(manifest.peerDependencies)) {
    const entries = Object.entries(manifest.peerDependencies).filter(([name]) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'))
    if (entries.length > 0) peerRanges = Object.fromEntries(entries)
  }
  return { range, peerRanges, admitted: null, source: null }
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
  checks.push(...emptyChecksSkip('L3', 'artifact packing failed', ['L3.loop', 'L3.probe-tool', 'L3.hook-chain', 'L3.workspace', 'L3.runtime-errors']))
  checks.push(...emptyChecksSkip('L4', 'artifact packing failed', ['L4.scenarios']))
  if (options.full) checks.push(...emptyChecksSkip('L5', 'artifact packing failed', ['L5.uninstall']))
}

/**
 * Run the full verification pipeline.
 * @param {{input:string,dsh?:string,runtime?:object,configPath?:string,cwd?:string,env?:Record<string,string|undefined>,installed?:boolean,ignoreScripts?:boolean,full?:boolean,keepTemp?:boolean,timeoutMs?:number,register?:boolean,stateDir?:string,keepHistory?:number,tempParent?:string,log?:Function}} [options]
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

  const runtime = options.runtime ?? await resolveRuntime({ dsh: options.dsh, cwd, pluginDir, env: parentEnv })
  if (runtime.version === undefined) {
    const { getRuntimeVersion } = await import('./runtime.mjs')
    runtime.version = await getRuntimeVersion(runtime, { env: dshBaseEnv(parentEnv), cwd })
  }
  const dshVersion = runtime.version
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? Math.trunc(options.timeoutMs) : DEFAULT_TIMEOUT_MS
  const tempParent = options.tempParent === undefined ? os.tmpdir() : path.resolve(String(options.tempParent))
  fs.mkdirSync(tempParent, { recursive: true })
  const tempRoot = fs.mkdtempSync(path.join(tempParent, 'dsh-plugin-runtime-gate-'))
  const home = path.join(tempRoot, 'home')
  const workspacesDir = path.join(tempRoot, 'workspaces')
  const artifactsDir = path.join(tempRoot, 'artifacts')
  const packDir = path.join(tempRoot, 'pack')
  for (const dir of [home, workspacesDir, artifactsDir, packDir]) fs.mkdirSync(dir, { recursive: true })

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
  let declared = { range: null, peerRanges: null, admitted: null, source: null }
  let packed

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
    const sanitizedChecks = sanitizeChecks(checks)
    const highestLevel = highestLevelFromChecks(sanitizedChecks)
    const verdict = verdictFromChecks(sanitizedChecks)
    const observationsObj = genericRun === undefined ? {
      hookEventsSeen: [], hookCounts: {}, targetEntries: [], probeToolCount: 0, toolResultIsError: false,
      workspaceChanges: [], mockMainRequests: 0, mockAuxiliaryRequests: 0, scenarios: scenarioResults,
    } : {
      hookEventsSeen: Object.keys(genericRun.observations?.hooks ?? {}).sort(),
      hookCounts: genericRun.observations?.hooks ?? {},
      targetEntries: genericChecks.find(item => item.id === 'L2.activate')?.evidence?.entries ?? [],
      probeToolCount: genericRun.toolCalls.filter(call => call.tool === 'gate_probe').length,
      toolResultIsError: genericRun.toolResults.some(result => result.status !== 'completed'),
      workspaceChanges: genericRun.workspaceChanges,
      mockMainRequests: genericRun.mockState?.mainRequests?.length ?? 0,
      mockAuxiliaryRequests: genericRun.mockState?.auxiliaryRequests ?? 0,
      scenarios: scenarioResults,
    }
    const receipt = finalizeReceipt(redactReceiptValue({
      schemaVersion: 1,
      kind: 'dsh-plugin-runtime-gate/receipt',
      runner: { name: PACKAGE_NAME, version: packageVersion(), profile: PROFILE_NAME, nodeVersion: process.version },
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
    }))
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
    if (typeof packed.tarballPath !== 'string' || packed.tarballPath === '' || !fs.existsSync(packed.tarballPath)) {
      const tarballName = manifest.name.replace(/[^A-Za-z0-9._@+-]/g, '_') + '-' + manifest.version.replace(/[^A-Za-z0-9._@+-]/g, '_') + '.tgz'
      packed.tarballPath = path.join(packDir, tarballName)
      fs.writeFileSync(packed.tarballPath, packed.tarballBuffer)
    }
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
    }
    checks.push({
      id: 'L0.manifest',
      level: 'L0',
      status: 'pass',
      message: 'packed artifact manifest read; DSH install applies the official compatibility check',
      evidence: { name: manifest.name, version: manifest.version, manifestKind: packed.manifestKind, fileCount: packed.fileCount },
    })
    log('packed ' + manifest.name + '@' + manifest.version + ' (' + packed.fileCount + ' files)')

    log('installing into isolated DSH profile...')
    const targetInstall = await runPluginManager(runtime, ['add', packed.tarballPath], { parentEnv, home, cwd: tempRoot, timeoutMs })
    if (!targetInstall.ok) {
      const combined = String(targetInstall.stdout ?? '') + '\n' + String(targetInstall.stderr ?? '') + '\n' + String(targetInstall.error ?? '')
      const compat = isCompatibilityRejection(combined)
      const buildBlocked = isBuildScriptBlocked(combined)
      if (compat) { declared.admitted = false; declared.source = 'dsh-install' }
      checks.push({
        id: 'L1.install',
        level: 'L1',
        status: 'fail',
        code: compat ? 'declared-incompatible' : buildBlocked ? 'build-script-blocked' : targetInstall.timedOut ? 'install-timeout' : 'install-failed',
        message: sanitizeDiagnostic(targetInstall.timedOut ? 'dsh plugin add timed out' : (targetInstall.stderr || targetInstall.stdout || targetInstall.error || 'dsh plugin add failed'), MAX_RECEIPT_TEXT),
        evidence: { exitCode: targetInstall.code, timedOut: targetInstall.timedOut, durationMs: targetInstall.durationMs },
      })
      checks.push(...emptyChecksSkip('L2', 'install did not succeed', ['L2.activate']))
      checks.push(...emptyChecksSkip('L3', 'install did not succeed', ['L3.loop', 'L3.probe-tool', 'L3.hook-chain', 'L3.workspace', 'L3.runtime-errors']))
      checks.push(...emptyChecksSkip('L4', 'install did not succeed', ['L4.scenarios']))
      if (options.full === true) checks.push(...emptyChecksSkip('L5', 'install did not succeed', ['L5.uninstall']))
      return await finish()
    }

    declared.admitted = true
    declared.source = 'dsh-install'
    subject.enginesDsh = declared.range
    subject.peerRanges = declared.peerRanges
    const profileManifestPath = path.join(home, 'profiles', PROFILE_NAME, 'package.json')
    let profileManifest
    try { profileManifest = readJson(profileManifestPath) } catch { profileManifest = undefined }
    if (manifest.dsh?.bundle !== undefined) {
      const bundles = Array.isArray(profileManifest?.dsh?.profile?.bundles) ? profileManifest.dsh.profile.bundles : []
      if (!bundles.includes(manifest.name)) {
        const platforms = Array.isArray(manifest.dsh?.bundle?.platforms) ? manifest.dsh.bundle.platforms : null
        const code = platforms !== null && !platforms.includes(process.platform) ? 'unsupported-platform' : 'bundle-not-selected'
        checks.push({ id: 'L1.install', level: 'L1', status: 'fail', code, message: 'DSH installed the package but did not select its bundle in the temporary profile', evidence: { bundles } })
        checks.push(...emptyChecksSkip('L2', 'bundle was not selected', ['L2.activate']))
        checks.push(...emptyChecksSkip('L3', 'bundle was not selected', ['L3.loop', 'L3.probe-tool', 'L3.hook-chain', 'L3.workspace', 'L3.runtime-errors']))
        checks.push(...emptyChecksSkip('L4', 'bundle was not selected', ['L4.scenarios']))
        if (options.full === true) checks.push(...emptyChecksSkip('L5', 'bundle was not selected', ['L5.uninstall']))
        return await finish()
      }
    }
    if (profileManifest?.dependencies !== undefined && profileManifest.dependencies[manifest.name] === undefined) {
      warnings.push('profile package.json has no direct dependency record for ' + manifest.name)
    }
    checks.push({
      id: 'L1.install',
      level: 'L1',
      status: 'pass',
      message: 'installed in isolated temporary headless profile',
      evidence: { durationMs: targetInstall.durationMs, exitCode: 0, fileCount: packed.fileCount, tarballSha512: packed.tarballSha512, filesSha256: packed.filesSha256 },
    })

    const probePath = path.join(packDir, 'dsh-runtime-gate-probe.tgz')
    fs.writeFileSync(probePath, createProbeTarball())
    const probeInstall = await runPluginManager(runtime, ['add', probePath], { parentEnv, home, cwd: tempRoot, timeoutMs })
    if (!probeInstall.ok) {
      checks.push({ id: 'L1.probe-install', level: 'L1', status: 'fail', code: 'probe-install-failed', message: sanitizeDiagnostic(probeInstall.stderr || probeInstall.stdout || 'probe package install failed', MAX_RECEIPT_TEXT) })
      checks.push(...emptyChecksSkip('L2', 'probe install failed', ['L2.activate']))
      checks.push(...emptyChecksSkip('L3', 'probe install failed', ['L3.loop', 'L3.probe-tool', 'L3.hook-chain', 'L3.workspace', 'L3.runtime-errors']))
      checks.push(...emptyChecksSkip('L4', 'probe install failed', ['L4.scenarios']))
      if (options.full === true) checks.push(...emptyChecksSkip('L5', 'probe install failed', ['L5.uninstall']))
      return await finish()
    }
    checks.push({ id: 'L1.probe-install', level: 'L1', status: 'pass', message: 'runtime-gate probe package installed as a plain dependency', evidence: { durationMs: probeInstall.durationMs } })

    const overlays = writeOverlays(artifactsDir, { targetName: manifest.name, plainTarget: manifest.dsh?.bundle === undefined })
    let scenarioConfig
    let scenarioConfigError
    try {
      let configFile = options.configPath
      if (configFile !== undefined) configFile = path.resolve(String(configFile))
      else if (pluginDir !== undefined) configFile = findScenarioConfig(pluginDir)
      if (configFile !== undefined) scenarioConfig = readScenarioConfig(configFile)
    } catch (error) {
      scenarioConfigError = error instanceof ScenarioConfigError ? error.message : (error instanceof Error ? error.message : String(error))
    }
    const scenarioOverlayPaths = scenarioConfig?.profilePatch === undefined ? [overlays.mainPath] : [overlays.mainPath, scenarioConfig.profilePatch]

    mock = await startMockLlmServer()

    const smokeWorkspace = path.join(workspacesDir, 'smoke')
    fs.mkdirSync(smokeWorkspace, { recursive: true })
    const smokeObs = path.join(artifactsDir, 'observations-smoke.json')
    mock.setScript([
      { kind: 'tool', tool: 'gate_probe', input: { marker: GENERIC_PROBE_MARKER } },
      { kind: 'text', text: 'Runtime Gate probe completed.' },
    ])
    log('running generic headless agent loop...')
    genericRun = await runHeadless({
      runtime, parentEnv, home, workspace: smokeWorkspace, overlayPaths: scenarioOverlayPaths,
      prompt: 'Call the gate_probe tool once with marker "' + GENERIC_PROBE_MARKER + '", then reply with a short confirmation. This is an automated runtime verification run.',
      timeoutMs, mock, obsPath: smokeObs,
    })
    genericChecks = evaluateGenericGate({ run: genericRun, observations: genericRun.observations, manifest, targetName: manifest.name, allowedWorkspaceChanges: scenarioConfig?.activationWorkspaceChanges ?? [] })
    const activationCheck = genericChecks.find(item => item.id === 'L2.activate')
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
      const removeResult = await runPluginManager(runtime, ['remove', manifest.name], { parentEnv, home, cwd: tempRoot, timeoutMs })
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

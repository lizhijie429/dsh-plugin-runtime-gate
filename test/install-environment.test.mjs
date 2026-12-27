import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  extractDiagnosticCode,
  findDiagnosticPointer,
  formatInstallFailureMessage,
  isNetworkDiagnosticCode,
  readContainedTextFile,
  sanitizeDiagnostic,
  summarizeProcessDiagnostics,
} from '../lib/process.mjs'
import {
  VerifySetupError,
  normalizeHostServices,
  normalizePnpmPolicy,
  pnpmPolicyYaml,
  writeOverlays,
} from '../lib/verify.mjs'

test('diagnostics: extracts pnpm codes and prefers actionable stdout over a stderr log pointer', () => {
  const stdout = [
    'Progress: resolved 0, reused 1, downloaded 0, added 0',
    '[ERR_PNPM_FETCH_404] GET http://127.0.0.1:4995/@deepseek-ai%2Fcosmokit: Not Found - 404',
    '',
    'This error happened while installing the dependencies of dsh-zotero@1.9.0',
  ].join('\n')
  const stderr = 'dsh: plugin command failed; diagnostics: C:\\Users\\demo\\Temp\\profile\\.plugin-manager\\logs\\operation-x\\pnpm.log'
  assert.equal(extractDiagnosticCode(stdout), 'ERR_PNPM_FETCH_404')
  assert.equal(isNetworkDiagnosticCode('ERR_PNPM_FETCH_404'), false)
  assert.equal(isNetworkDiagnosticCode('ETIMEDOUT'), true)
  assert.equal(isNetworkDiagnosticCode('ERR_PNPM_META_FETCH_FAIL'), true)
  assert.equal(isNetworkDiagnosticCode('ERR_PNPM_NO_OFFLINE_META'), true)

  const diagnostics = summarizeProcessDiagnostics({ stdout, stderr, timeoutMs: 30000, roots: ['C:\\Users\\demo\\Temp\\profile'] })
  assert.equal(diagnostics.code, 'ERR_PNPM_FETCH_404')
  assert.equal(diagnostics.source, 'stdout')
  assert.match(diagnostics.excerpt, /Not Found - 404/)
  assert.match(diagnostics.excerpt, /This error happened/)
  assert.equal(diagnostics.excerpt.includes('C:\\Users\\demo'), false)
  assert.equal(diagnostics.timeoutMs, undefined, 'timeoutMs is only attached to a timed-out process')

  const message = formatInstallFailureMessage({ timedOut: false, timeoutMs: 30000, diagnostics })
  assert.match(message, /ERR_PNPM_FETCH_404/)
  assert.doesNotMatch(message, /diagnostics: <path>/)
})

test('diagnostics: keeps partial pnpm progress when a cold install times out', () => {
  const stdout = [
    'Progress: resolved 0, reused 1, downloaded 0, added 0',
    '[WARN] Using the store at D:\\.pnpm-store\\v11',
  ].join('\n')
  const diagnostics = summarizeProcessDiagnostics({ stdout, stderr: 'dsh: initialized profile headless at C:\\Temp\\home', timedOut: true, timeoutMs: 8000, roots: ['C:\\Temp'] })
  assert.equal(diagnostics.timedOut, true)
  assert.equal(diagnostics.timeoutMs, 8000)
  assert.equal(diagnostics.source, 'stdout')
  assert.match(diagnostics.excerpt, /Progress: resolved 0/)
  const message = formatInstallFailureMessage({ timedOut: true, timeoutMs: 8000, diagnostics })
  assert.match(message, /timed out after 8s/)
  assert.match(message, /Progress: resolved 0/)
})

test('diagnostics: identifies ignored builds, DSH diagnostic pointers and URL credentials', () => {
  const stdout = 'Packages: +1\n[ERR_PNPM_IGNORED_BUILDS] Ignored build scripts: demo@1.0.0\n\nRun "pnpm approve-builds" to pick which dependencies should be allowed to run scripts.'
  assert.equal(extractDiagnosticCode(stdout), 'ERR_PNPM_IGNORED_BUILDS')
  assert.equal(findDiagnosticPointer('dsh: plugin command failed; diagnostics: C:\\tmp\\profile\\pnpm.log'), 'C:\\tmp\\profile\\pnpm.log')
  const redacted = sanitizeDiagnostic('GET https://user:password@example.com/private/pkg failed')
  assert.equal(redacted.includes('user:password'), false)
  assert.match(redacted, /https:\/\/\[redacted\]@example\.com/)
})

test('diagnostics: bounded log reads are confined to known roots', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-diag-'))
  try {
    const log = path.join(root, 'nested', 'pnpm.log')
    fs.mkdirSync(path.dirname(log), { recursive: true })
    fs.writeFileSync(log, 'old\nERR_PNPM_FETCH_404 actionable tail\n', 'utf8')
    const text = readContainedTextFile(log, [root], 40)
    assert.match(text, /actionable tail/)
    assert.equal(readContainedTextFile(log, [path.join(root, 'other')], 40), null)
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('pnpm policy: normalizes opt-in build policy and renders safe YAML', () => {
  const policy = normalizePnpmPolicy({ allowBuild: ['dsh-a', '@scope/b'], ignoreBuild: ['dsh-c'], strictDepBuilds: 'false' })
  assert.equal(policy.source, 'cli')
  assert.equal(policy.strictDepBuilds, false)
  assert.equal(policy.allowBuilds.get('dsh-a'), true)
  assert.equal(policy.allowBuilds.get('@scope/b'), true)
  assert.equal(policy.allowBuilds.get('dsh-c'), false)
  const yaml = pnpmPolicyYaml(policy)
  assert.match(yaml, /^strictDepBuilds: false$/m)
  assert.match(yaml, /^allowBuilds:$/m)
  assert.match(yaml, /^  '@scope\/b': true$/m)
  assert.match(yaml, /^  'dsh-c': false$/m)
  assert.equal(normalizePnpmPolicy({}).source, 'isolated-default')
  assert.throws(() => normalizePnpmPolicy({ allowBuild: ['same'], ignoreBuild: ['same'] }), VerifySetupError)
  assert.throws(() => normalizePnpmPolicy({ strictDepBuilds: 'maybe' }), VerifySetupError)
})

test('host services: overlay composes real official providers only when opted in', () => {
  assert.equal(normalizeHostServices(undefined), 'none')
  assert.equal(normalizeHostServices('WEB'), 'web')
  assert.throws(() => normalizeHostServices('desktop'), VerifySetupError)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-overlay-'))
  try {
    const none = writeOverlays(dir, { targetName: 'demo', plainTarget: true, hostServices: 'none' })
    assert.equal(none.hostServicesPath, undefined)
    const mainYaml = fs.readFileSync(none.mainPath, 'utf8')
    assert.ok(mainYaml.indexOf('id: runtime-gate-target') < mainYaml.indexOf('id: runtime-gate-probe'), 'the probe must activate last so tail sentinels follow target listeners')
    const web = writeOverlays(dir, { targetName: 'demo', plainTarget: true, hostServices: 'web' })
    assert.equal(typeof web.hostServicesPath, 'string')
    const yaml = fs.readFileSync(web.hostServicesPath, 'utf8')
    assert.match(yaml, /- id: credentials\n  disabled: false/)
    assert.match(yaml, /@deepseek-ai\/dsh-api-workspace-files/)
    assert.match(yaml, /@deepseek-ai\/dsh-host-webserver/)
    assert.match(yaml, /@deepseek-ai\/dsh-client-connection/)
    assert.match(yaml, /port: 0/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

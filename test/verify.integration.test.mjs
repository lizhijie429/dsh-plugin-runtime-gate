/**
 * Real-runtime integration tests. They auto-skip only when no DSH runtime is
 * installed; a runtime that is found but unsupported fails instead of skipping.
 * Supported range: ^0.3.0-rc.4 || ^0.4.0-rc.1. Each run uses an isolated DSH_HOME under os.tmpdir() and never
 * mutates the user's DSH home/profile.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { resolveRuntime } from '../lib/runtime.mjs'
import { verifyPlugin } from '../lib/verify.mjs'
import { runCli } from '../lib/cli.mjs'
import { diffSnapshots, snapshotDirectory } from '../lib/assertions.mjs'
import { readRegistry } from '../lib/registry.mjs'
import { packPlugin } from '../lib/pack.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const FIXTURES = path.join(import.meta.dirname, 'fixtures')

let runtime
let skipReason = false
let runtimeFailure
try {
  runtime = await resolveRuntime({ cwd: ROOT, pluginDir: ROOT, env: process.env })
} catch (error) {
  if (error?.code === 'runtime-unsupported' || error?.code === 'runtime-probe-failed') runtimeFailure = error
  else skipReason = error instanceof Error ? error.message : String(error)
}

function skipOrFail(t) {
  if (runtimeFailure !== undefined) {
    assert.fail('a DSH runtime candidate was found but is not usable (' + runtimeFailure.code + '): ' + runtimeFailure.message)
  }
  if (runtime === undefined) {
    if (process.env.RUNTIME_GATE_REQUIRE_DSH === '1') {
      assert.fail('this run requires a real supported DSH runtime, but none was available: ' + skipReason)
    }
    t.skip('DSH runtime unavailable: ' + skipReason)
    return true
  }
  return false
}

function assertTempParentClean(sandbox) {
  assert.deepEqual(fs.readdirSync(sandbox.tempParent), [], 'temporary verification directories must be cleaned up')
}

function makeSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-it-'))
  const userHome = path.join(root, 'user-home')
  fs.mkdirSync(path.join(userHome, 'profiles', 'headless'), { recursive: true })
  fs.writeFileSync(path.join(userHome, 'profiles', 'headless', 'sentinel.txt'), 'user profile must stay untouched\n')
  const env = { ...process.env, DSH_HOME: userHome, FAKE_PARENT_SECRET: 'parent-secret-must-not-leak', GITHUB_TOKEN: 'ghp_abcdefghijklmnop' }
  const tempParent = path.join(root, 'tmp')
  fs.mkdirSync(tempParent, { recursive: true })
  return { root, userHome, env, stateDir: path.join(root, 'state'), outDir: path.join(root, 'out'), tempParent }
}

function memoryIo() {
  const out = []; const err = []
  return { stdout: { write(chunk) { out.push(String(chunk)) } }, stderr: { write(chunk) { err.push(String(chunk)) } }, out: () => out.join(''), err: () => err.join('') }
}

test('integration: real DSH verifies a plugin with scenarios and --full via the CLI, registers a receipt and keeps the user profile untouched', { timeout: 420000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  const beforeHome = snapshotDirectory(sandbox.userHome)
  try {
    const pluginDir = path.join(sandbox.root, '插件 测试 hello')
    fs.cpSync(path.join(FIXTURES, 'hello'), pluginDir, { recursive: true })
    const io = memoryIo()
    const exitCode = await runCli(['verify', pluginDir, '--dsh', runtime.kind === 'desktop' ? runtime.command : runtime.packageDir, '--full', '--json', '--out', sandbox.outDir, '--register', '--state-dir', sandbox.stateDir, '--timeout', '180'], { cwd: sandbox.root, env: sandbox.env, tempParent: sandbox.tempParent, ...io })
    assert.equal(exitCode, 0, 'verify exit code; stdout=' + io.out().slice(0, 300) + ' stderr=' + io.err().slice(-500))
    const receipt = JSON.parse(io.out())
    assert.equal(receipt.kind, 'dsh-plugin-runtime-gate/receipt')
    assert.equal(receipt.subject.name, 'dsh-gate-hello')
    assert.equal(receipt.subject.version, '1.0.0')
    assert.deepEqual(receipt.subject.manifestKind, ['bundle'])
    assert.equal(receipt.declared.range, '^0.3.0-rc.4 || ^0.4.0-rc.1')
    assert.equal(receipt.declared.admitted, true)
    assert.equal(receipt.declared.source, 'dsh-install')
    assert.equal(receipt.declared.exempted, false)
    assert.equal(receipt.declared.exemption, null)
    assert.equal(receipt.runtime.dshVersion, runtime.version)
    assert.equal(receipt.runtime.platform, process.platform)
    assert.equal(receipt.runtime.arch, process.arch)
    assert.match(receipt.runtime.nodeVersion, /^v24\./)
    assert.equal(receipt.verdict, 'pass')
    assert.equal(receipt.highestLevel, 'L5')
    assert.ok(receipt.checks.every(item => item.status === 'pass' || item.status === 'skip'), JSON.stringify(receipt.checks.filter(item => item.status !== 'pass' && item.status !== 'skip')))
    const byId = Object.fromEntries(receipt.checks.map(item => [item.id, item]))
    assert.equal(byId['L2.activate'].status, 'pass')
    assert.equal(byId['L3.hook-chain'].status, 'pass')
    assert.equal(byId['L3.probe-tool'].status, 'pass')
    assert.equal(byId['L3.fs-chain'].status, 'pass')
    assert.equal(byId['L3.lifecycle'].status, 'pass')
    assert.equal(byId['L4.scenario.hello tool greeting.tool-calls'].status, 'pass')
    assert.equal(byId['L4.scenario.hello tool greeting.mock-script'].status, 'pass')
    assert.equal(byId['L5.profile-boots-without-plugin'].status, 'pass')
    assert.equal(byId['L5.target-entry-absent'].status, 'pass')
    assert.equal(byId.cleanup.status, 'pass')
    assert.equal(receipt.observations.probeToolCount, 1)
    assert.equal(receipt.observations.scenarios.length, 1)
    assert.equal(receipt.observations.scenarios[0].status, 'pass')
    assert.ok(receipt.observations.targetEntries.some(entry => entry.name === 'dsh-gate-hello' && entry.state === 2))
    for (const hook of ['system-prompt/assemble', 'agent/pre-step', 'agent/request', 'llm/stream', 'tools/pre-execute', 'tools/execute', 'tools/post-execute', 'tools/result', 'fs/write-intent', 'fs/edit-intent', 'working-directory/access', 'session/created', 'session/event', 'session/flush', 'agent/created', 'agent/status', 'agent/inbox/inserted', 'agent/inbox/claimed', 'agent/assistant-stream', 'agent/turn-stopping', 'agent/disposed']) assert.ok(receipt.observations.hookEventsSeen.includes(hook), 'missing observed hook ' + hook)
    assert.equal(receipt.warnings.length, 0)

    const registry = readRegistry(sandbox.stateDir)
    assert.equal(registry.receipts.length, 1)
    assert.equal(registry.receipts[0].receiptDigest, receipt.receiptDigest)
    const writtenReceipt = JSON.parse(fs.readFileSync(path.join(sandbox.outDir, 'receipt.json'), 'utf8'))
    assert.equal(writtenReceipt.receiptDigest, receipt.receiptDigest)
    const summary = fs.readFileSync(path.join(sandbox.outDir, 'summary.md'), 'utf8')
    assert.match(summary, /Verdict: \*\*pass\*\* \(highest observed level L5\)/)

    const matrixIo = memoryIo()
    const matrixCode = await runCli(['matrix', '--merge', sandbox.outDir, '--json'], { cwd: sandbox.root, env: sandbox.env, ...matrixIo })
    assert.equal(matrixCode, 0)
    const matrix = JSON.parse(matrixIo.out())
    assert.equal(matrix.kind, 'dsh-plugin-runtime-gate/matrix')
    assert.equal(matrix.subjects.length, 1)
    assert.equal(matrix.subjects[0].name, 'dsh-gate-hello')
    assert.equal(matrix.subjects[0].cells[0].verdict, 'pass')
    assert.equal(matrix.subjects[0].cells[0].highestLevel, 'L5')
    assert.equal(matrix.subjects[0].cells[0].declaredAdmitted, true)

    assert.deepEqual(diffSnapshots(beforeHome, snapshotDirectory(sandbox.userHome)), [], 'user DSH_HOME must not be modified')
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('integration: --installed directly packs an installed directory and still selects its bundle', { timeout: 180000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const installedDir = path.join(sandbox.root, 'installed-copy')
    fs.cpSync(path.join(FIXTURES, 'hello'), installedDir, { recursive: true })
    const result = await verifyPlugin({ input: installedDir, installed: true, runtime, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000 })
    const receipt = result.receipt
    assert.equal(receipt.verdict, 'pass', JSON.stringify(receipt.checks.filter(item => item.status === 'fail')))
    assert.equal(receipt.highestLevel, 'L4')
    assert.equal(receipt.subject.sourceType, 'installed-dir')
    assert.equal(receipt.subject.packedBy, 'direct')
    assert.equal(receipt.checks.find(item => item.id === 'L1.install').status, 'pass')
    assert.equal(receipt.checks.find(item => item.id === 'L4.scenario.hello tool greeting.tool-calls').status, 'pass')
    assert.equal(result.artifacts.tempRemoved, true)
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
test('integration: swallowed waterfall is reported as hook-chain-broken at L2', { timeout: 180000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const result = await verifyPlugin({ input: path.join(FIXTURES, 'bad-hook'), runtime, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000 })
    const receipt = result.receipt
    assert.equal(receipt.verdict, 'fail')
    assert.equal(receipt.highestLevel, 'L2')
    const check = receipt.checks.find(item => item.id === 'L3.hook-chain')
    assert.equal(check.status, 'fail')
    assert.equal(check.code, 'hook-chain-broken')
    assert.match(check.message, /tools\/pre-execute/)
    assert.equal(receipt.declared.admitted, true)
    assert.equal(result.artifacts.tempRemoved, true)
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('integration: a plain target with a synchronous swallowed hook fails the entry/tail check', { timeout: 180000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const result = await verifyPlugin({ input: path.join(FIXTURES, 'bad-hook-plain'), runtime, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000 })
    const check = result.receipt.checks.find(item => item.id === 'L3.hook-chain')
    assert.equal(result.receipt.verdict, 'fail')
    assert.equal(check.status, 'fail')
    assert.equal(check.code, 'hook-chain-broken')
    assert.match(check.message, /tools\/pre-execute/)
    assert.equal(result.artifacts.tempRemoved, true)
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('integration: a hook registered inside the 500 ms settle window and before the tail sentinel is caught by entry/tail counts', { timeout: 180000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const result = await verifyPlugin({ input: path.join(FIXTURES, 'bad-hook-late'), runtime, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000 })
    const check = result.receipt.checks.find(item => item.id === 'L3.hook-chain')
    assert.equal(result.receipt.verdict, 'fail')
    assert.equal(check.status, 'fail')
    assert.equal(check.code, 'hook-chain-broken')
    assert.match(check.message, /tools\/pre-execute/)
    const entries = result.receipt.observations.hookEntryCounts['tools/pre-execute'] ?? 0
    const tails = result.receipt.observations.hookCounts['tools/pre-execute'] ?? 0
    assert.ok(entries >= 1, 'the prepend entry sentinel must observe the dispatch')
    assert.ok(entries > tails, 'a swallow between the entry and tail sentinels leaves the tail count lower')
    assert.equal(result.artifacts.tempRemoved, true)
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('integration: an 800 ms delayed swallowing listener registered during agent/pre-step is caught by deterministic tail tracking', { timeout: 180000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const result = await verifyPlugin({ input: path.join(FIXTURES, 'bad-hook-late-800'), runtime, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000 })
    const check = result.receipt.checks.find(item => item.id === 'L3.hook-chain')
    assert.equal(result.receipt.verdict, 'fail')
    assert.equal(check.status, 'fail')
    assert.equal(check.code, 'hook-chain-broken')
    assert.match(check.message, /registered after the tail sentinel/)
    assert.ok(result.receipt.observations.hookChainViolations.some(item => item.event === 'tools/pre-execute'), JSON.stringify(result.receipt.observations.hookChainViolations))
    assert.equal(result.artifacts.tempRemoved, true)
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('integration: a listener lazily registered from session/created is caught deterministically', { timeout: 180000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const result = await verifyPlugin({ input: path.join(FIXTURES, 'bad-hook-lazy'), runtime, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000 })
    const check = result.receipt.checks.find(item => item.id === 'L3.hook-chain')
    assert.equal(result.receipt.verdict, 'fail')
    assert.equal(check.status, 'fail')
    assert.equal(check.code, 'hook-chain-broken')
    assert.match(check.message, /registered after the tail sentinel/)
    assert.ok(result.receipt.observations.hookChainViolations.some(item => item.event === 'tools/pre-execute'), JSON.stringify(result.receipt.observations.hookChainViolations))
    assert.equal(result.artifacts.tempRemoved, true)
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('integration: a companion that swallows tools/pre-execute fails the target run', { timeout: 180000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const compTemp = path.join(sandbox.root, 'bad-comp-pack-temp')
    fs.mkdirSync(compTemp, { recursive: true })
    const compPacked = await packPlugin(path.join(FIXTURES, 'bad-companion'), { tempDir: compTemp, env: sandbox.env })
    const result = await verifyPlugin({ input: path.join(FIXTURES, 'hello'), runtime, companions: [compPacked.tarballPath], cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000 })
    const check = result.receipt.checks.find(item => item.id === 'L3.hook-chain')
    assert.equal(result.receipt.verdict, 'fail')
    assert.equal(check.status, 'fail')
    assert.equal(check.code, 'hook-chain-broken')
    assert.match(check.message, /tools\/pre-execute/)
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('integration: unexpected workspace side effect is reported as unexpected-workspace-change', { timeout: 180000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const result = await verifyPlugin({ input: path.join(FIXTURES, 'bad-file'), runtime, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000 })
    const receipt = result.receipt
    assert.equal(receipt.verdict, 'fail')
    assert.equal(receipt.highestLevel, 'L2')
    const check = receipt.checks.find(item => item.id === 'L3.workspace')
    assert.equal(check.status, 'fail')
    assert.equal(check.code, 'unexpected-workspace-change')
    assert.match(check.message, /unexpected-from-plugin\.txt/)
    assert.ok(receipt.observations.workspaceChanges.some(change => change.path === 'unexpected-from-plugin.txt'))
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('integration: an activation crash is reported as entry-inactive and stops at L1', { timeout: 180000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const result = await verifyPlugin({ input: path.join(FIXTURES, 'crash'), runtime, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000 })
    const receipt = result.receipt
    assert.equal(receipt.verdict, 'fail')
    assert.equal(receipt.highestLevel, 'L1')
    const activate = receipt.checks.find(item => item.id === 'L2.activate')
    assert.equal(activate.status, 'fail')
    assert.equal(activate.code, 'entry-inactive')
    assert.ok(activate.evidence.entries.some(entry => entry.name === 'dsh-gate-crash' && entry.state === 3))
    assert.equal(receipt.checks.find(item => item.id === 'L3.loop').status, 'skip')
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('integration: declared incompatible engines.dsh is rejected by the real DSH installer', { timeout: 120000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const result = await verifyPlugin({ input: path.join(FIXTURES, 'incompatible'), runtime, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 120000 })
    const receipt = result.receipt
    assert.equal(receipt.verdict, 'fail')
    assert.equal(receipt.highestLevel, 'L0')
    assert.deepEqual(receipt.declared, { range: '0.2.2-rc.5', peerRanges: null, admitted: false, source: 'dsh-install', exempted: false, exemption: null })
    const install = receipt.checks.find(item => item.id === 'L1.install')
    assert.equal(install.status, 'fail')
    assert.equal(install.code, 'declared-incompatible')
    assert.match(install.message, /incompatible/)
    assert.ok(receipt.checks.filter(item => item.level === 'L2').every(item => item.status === 'skip'))
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('integration: tarball input automatically loads its packaged L4 scenario config', { timeout: 180000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const packTemp = path.join(sandbox.root, 'pack-temp')
    fs.mkdirSync(packTemp, { recursive: true })
    const packed = await packPlugin(path.join(FIXTURES, 'hello'), { tempDir: packTemp, env: sandbox.env })
    assert.equal(packed.sourceType, 'local-dir')
    const result = await verifyPlugin({ input: packed.tarballPath, runtime, expectTarballSha512: packed.tarballSha512, expectFilesSha256: packed.filesSha256, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000 })
    const receipt = result.receipt
    assert.equal(receipt.verdict, 'pass', JSON.stringify(receipt.checks.filter(item => item.status === 'fail')))
    assert.equal(receipt.subject.sourceType, 'tarball')
    const expectationsCheck = receipt.checks.find(item => item.id === 'L0.expectations')
    assert.equal(expectationsCheck.status, 'pass')
    assert.equal(expectationsCheck.evidence.matched, true)
    assert.deepEqual(expectationsCheck.evidence.expected, { tarballSha512: packed.tarballSha512, filesSha256: packed.filesSha256, gitHead: null })
    assert.equal(expectationsCheck.evidence.actual.tarballSha512, packed.tarballSha512)
    assert.equal(receipt.highestLevel, 'L4')
    assert.equal(receipt.checks.find(item => item.id === 'L4.scenario.hello tool greeting.tool-calls').status, 'pass')
    assert.equal(receipt.observations.scenarios.length, 1)
    assert.equal(receipt.observations.scenarios[0].status, 'pass')
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('integration: artifact hash and Git-head expectations fail at L0 before installation', { timeout: 120000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const packTemp = path.join(sandbox.root, 'pack-temp')
    fs.mkdirSync(packTemp, { recursive: true })
    const packed = await packPlugin(path.join(FIXTURES, 'hello'), { tempDir: packTemp, env: sandbox.env })
    const badHash = await verifyPlugin({ input: packed.tarballPath, runtime, expectTarballSha512: 'sha512-not-the-reviewed-artifact', cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 120000 })
    assert.equal(badHash.receipt.verdict, 'fail')
    assert.equal(badHash.receipt.highestLevel, 'L0')
    const hashCheck = badHash.receipt.checks.find(item => item.id === 'L0.expectations')
    assert.equal(hashCheck.status, 'fail')
    assert.equal(hashCheck.code, 'artifact-expectation-mismatch')
    assert.equal(hashCheck.evidence.matched, false)
    assert.equal(hashCheck.evidence.expected.tarballSha512, 'sha512-not-the-reviewed-artifact')
    assert.equal(hashCheck.evidence.expected.filesSha256, null)
    assert.equal(hashCheck.evidence.expected.gitHead, null)
    assert.equal(badHash.receipt.checks.find(item => item.id === 'L1.install').status, 'skip')
    const badGit = await verifyPlugin({ input: path.join(FIXTURES, 'hello'), runtime, expectGitHead: '0000000000000000000000000000000000000000', cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 120000 })
    assert.equal(badGit.receipt.verdict, 'fail')
    assert.equal(badGit.receipt.highestLevel, 'L0')
    assert.equal(badGit.receipt.checks.find(item => item.id === 'L0.expectations').code, 'git-head-mismatch')

    // A matching commit is not enough when uncommitted changes alter the packed artifact.
    const dirtyRepo = path.join(sandbox.root, 'dirty-fixture')
    fs.cpSync(path.join(FIXTURES, 'hello'), dirtyRepo, { recursive: true })
    const git = (...args) => execFileSync('git', args, { cwd: dirtyRepo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    git('init', '-q')
    git('config', 'user.email', 'tester@example.invalid')
    git('config', 'user.name', 'Tester')
    git('add', '.')
    git('commit', '-q', '-m', 'fixture base')
    const head = git('rev-parse', 'HEAD')
    fs.appendFileSync(path.join(dirtyRepo, 'package.json'), '\n', 'utf8')
    const dirty = await verifyPlugin({ input: dirtyRepo, runtime, expectGitHead: head, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 120000 })
    assert.equal(dirty.receipt.verdict, 'fail')
    assert.equal(dirty.receipt.highestLevel, 'L0')
    const dirtyCheck = dirty.receipt.checks.find(item => item.id === 'L0.expectations')
    assert.equal(dirtyCheck.code, 'git-head-mismatch')
    assert.ok(dirtyCheck.evidence.mismatches.includes('gitHeadDirty'))
    assert.equal(dirtyCheck.evidence.matched, false)
    assert.equal(dirtyCheck.evidence.expected.gitHead, head)
    assert.equal(dirty.receipt.checks.find(item => item.id === 'L1.install').status, 'skip')
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
test('integration: --allow-version records declared rejection and observed pass via a temporary exact-version exemption', { timeout: 180000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const result = await verifyPlugin({ input: path.join(FIXTURES, 'incompatible'), runtime, allowVersion: true, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000 })
    const receipt = result.receipt
    assert.equal(receipt.verdict, 'pass', JSON.stringify(receipt.checks.filter(item => item.status === 'fail')))
    assert.equal(receipt.highestLevel, 'L3')
    assert.deepEqual(receipt.declared, { range: '0.2.2-rc.5', peerRanges: null, admitted: false, source: 'dsh-install', exempted: true, exemption: 'temp-exact-version' })
    const install = receipt.checks.find(item => item.id === 'L1.install')
    assert.equal(install.status, 'pass')
    assert.match(install.message, /temporary exact-version exemption/)
    assert.equal(receipt.checks.find(item => item.id === 'L2.activate').status, 'pass')
    assert.ok(receipt.warnings.some(item => /temporary exact-version exemption/.test(item)))
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('integration: upgrade verification installs the previous version first and confirms the new version replaces it', { timeout: 180000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const oldDir = path.join(sandbox.root, 'hello-old')
    fs.cpSync(path.join(FIXTURES, 'hello'), oldDir, { recursive: true })
    const oldManifest = JSON.parse(fs.readFileSync(path.join(oldDir, 'package.json'), 'utf8'))
    oldManifest.version = '0.9.0'
    fs.writeFileSync(path.join(oldDir, 'package.json'), JSON.stringify(oldManifest, null, 2) + '\n', 'utf8')
    const oldPackTemp = path.join(sandbox.root, 'old-pack-temp')
    fs.mkdirSync(oldPackTemp, { recursive: true })
    const oldPacked = await packPlugin(oldDir, { tempDir: oldPackTemp, env: sandbox.env })
    const result = await verifyPlugin({ input: path.join(FIXTURES, 'hello'), runtime, upgradeFrom: oldPacked.tarballPath, full: true, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000 })
    const receipt = result.receipt
    assert.equal(receipt.verdict, 'pass', JSON.stringify(receipt.checks.filter(item => item.status === 'fail')))
    assert.equal(receipt.highestLevel, 'L5')
    assert.equal(receipt.subject.upgradeFrom.name, 'dsh-gate-hello')
    assert.equal(receipt.subject.upgradeFrom.version, '0.9.0')
    assert.equal(receipt.checks.find(item => item.id === 'L1.upgrade-from').status, 'pass')
    assert.equal(receipt.checks.find(item => item.id === 'L1.install').status, 'pass')
    assert.equal(receipt.checks.find(item => item.id === 'L1.install').evidence.installedVersion, '1.0.0')
    assert.equal(receipt.checks.find(item => item.id === 'L5.dependency-removed').status, 'pass')
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('integration: --with installs and activates a plain companion in the same temporary profile', { timeout: 180000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const compTemp = path.join(sandbox.root, 'comp-pack-temp')
    fs.mkdirSync(compTemp, { recursive: true })
    const compPacked = await packPlugin(path.join(FIXTURES, 'companion'), { tempDir: compTemp, env: sandbox.env })
    const result = await verifyPlugin({ input: path.join(FIXTURES, 'hello'), runtime, companions: [compPacked.tarballPath], cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000 })
    const receipt = result.receipt
    assert.equal(receipt.verdict, 'pass', JSON.stringify(receipt.checks.filter(item => item.status === 'fail')))
    assert.equal(receipt.highestLevel, 'L4')
    assert.equal(receipt.checks.find(item => item.id === 'L1.companions').status, 'pass')
    assert.equal(receipt.checks.find(item => item.id === 'L1.composition').status, 'pass')
    assert.equal(receipt.checks.find(item => item.id === 'L2.companions').status, 'pass')
    assert.equal(receipt.observations.companions.length, 1)
    assert.equal(receipt.observations.companions[0].name, 'dsh-gate-companion')
    assert.equal(receipt.observations.companions[0].entryActive, true)
    assert.equal(receipt.observations.composition.plugins.length, 2)
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('integration: swallowing fs/edit-intent is detected by the expanded fs chain check', { timeout: 180000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const result = await verifyPlugin({ input: path.join(FIXTURES, 'bad-fs-hook'), runtime, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000 })
    const receipt = result.receipt
    assert.equal(receipt.verdict, 'fail')
    assert.equal(receipt.highestLevel, 'L2')
    const hookCheck = receipt.checks.find(item => item.id === 'L3.hook-chain')
    assert.equal(hookCheck.status, 'fail')
    assert.equal(hookCheck.code, 'hook-chain-broken')
    assert.match(hookCheck.message, /fs\/edit-intent/)
    const fsCheck = receipt.checks.find(item => item.id === 'L3.fs-chain')
    assert.equal(fsCheck.status, 'fail')
    assert.equal(fsCheck.code, 'fs-hook-chain-broken')
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('integration: isolated pnpm build policy is inconclusive and explicit policy reaches install', { timeout: 360000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const fixture = path.join(FIXTURES, 'build-script')
    const defaultResult = await verifyPlugin({ input: fixture, runtime, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000 })
    const defaultReceipt = defaultResult.receipt
    assert.equal(defaultReceipt.verdict, 'inconclusive')
    assert.equal(defaultReceipt.environment.pnpm.policySource, 'isolated-default')
    const blocked = defaultReceipt.checks.find(item => item.id === 'L1.install')
    assert.equal(blocked.status, 'inconclusive')
    assert.equal(blocked.code, 'build-script-blocked')
    assert.equal(blocked.evidence.diagnostics.code, 'ERR_PNPM_IGNORED_BUILDS')
    assert.match(blocked.message, /ERR_PNPM_IGNORED_BUILDS/)
    assert.ok(defaultReceipt.warnings.some(item => /isolated default pnpm policy/.test(item)))
    assertTempParentClean(sandbox)

    const explicitResult = await verifyPlugin({
      input: fixture, runtime, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000, full: true,
      strictDepBuilds: false, ignoreBuild: ['dsh-gate-build-script'],
    })
    const explicitReceipt = explicitResult.receipt
    assert.equal(explicitReceipt.environment.pnpm.policySource, 'cli')
    assert.equal(explicitReceipt.environment.pnpm.strictDepBuilds, false)
    assert.equal(explicitReceipt.environment.pnpm.allowBuilds['dsh-gate-build-script'], false)
    assert.equal(explicitReceipt.checks.find(item => item.id === 'L1.install').status, 'pass')
    assert.equal(explicitReceipt.verdict, 'pass', JSON.stringify(explicitReceipt.checks.filter(item => item.status === 'fail')))
    assert.equal(explicitReceipt.highestLevel, 'L5')
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('integration: host-services opt-in composes real providers and clears only true missing services', { timeout: 420000 }, async t => {
  if (skipOrFail(t)) return
  const sandbox = makeSandbox()
  try {
    const fixture = path.join(FIXTURES, 'host-services')
    const defaultResult = await verifyPlugin({ input: fixture, runtime, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000 })
    const defaultReceipt = defaultResult.receipt
    assert.equal(defaultReceipt.verdict, 'inconclusive')
    assert.equal(defaultReceipt.environment.hostServices, 'none')
    const activation = defaultReceipt.checks.find(item => item.id === 'L2.activate')
    assert.equal(activation.status, 'inconclusive')
    assert.equal(activation.code, 'env-service-missing')
    const missing = activation.evidence.entries[0].missingServices
    assert.deepEqual(missing, ['webServer', 'connection', 'workspaceFiles'])
    assert.equal(missing.includes('workingDirectory'), false)
    assert.equal(missing.includes('sandboxPolicy'), false)
    assert.ok(defaultReceipt.warnings.some(item => /--host-services web/.test(item)))
    assertTempParentClean(sandbox)

    const webResult = await verifyPlugin({ input: fixture, runtime, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 180000, full: true, hostServices: 'web' })
    const webReceipt = webResult.receipt
    assert.equal(webReceipt.environment.hostServices, 'web')
    assert.equal(webReceipt.checks.find(item => item.id === 'L2.activate').status, 'pass')
    assert.equal(webReceipt.observations.targetEntries[0].state, 2)
    assert.deepEqual(webReceipt.observations.targetEntries[0].missingServices, [])
    assert.equal(webReceipt.verdict, 'pass', JSON.stringify(webReceipt.checks.filter(item => item.status === 'fail')))
    assert.equal(webReceipt.highestLevel, 'L5')
    assertTempParentClean(sandbox)
  } finally {
    fs.rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

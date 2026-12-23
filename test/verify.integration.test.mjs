/**
 * Real-runtime integration tests. They auto-skip when no DSH ^0.3.0-rc.4 runtime
 * is installed. Each run uses an isolated DSH_HOME under os.tmpdir() and never
 * mutates the user's DSH home/profile.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveRuntime } from '../lib/runtime.mjs'
import { verifyPlugin } from '../lib/verify.mjs'
import { runCli } from '../lib/cli.mjs'
import { diffSnapshots, snapshotDirectory } from '../lib/assertions.mjs'
import { readRegistry } from '../lib/registry.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const FIXTURES = path.join(import.meta.dirname, 'fixtures')

let runtime
let skipReason = false
try {
  runtime = await resolveRuntime({ cwd: ROOT, pluginDir: ROOT, env: process.env })
  if (runtime.version !== '0.3.0-rc.4' && !/^0\.3\./.test(runtime.version)) { skipReason = 'found unsupported DSH ' + runtime.version; runtime = undefined }
} catch (error) {
  skipReason = error instanceof Error ? error.message : String(error)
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
  if (runtime === undefined) { t.skip('DSH runtime unavailable: ' + skipReason); return }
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
    assert.equal(receipt.declared.range, '^0.3.0-rc.4')
    assert.equal(receipt.declared.admitted, true)
    assert.equal(receipt.declared.source, 'dsh-install')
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
    assert.equal(byId['L4.scenario.hello tool greeting.tool-calls'].status, 'pass')
    assert.equal(byId['L4.scenario.hello tool greeting.mock-script'].status, 'pass')
    assert.equal(byId['L5.profile-boots-without-plugin'].status, 'pass')
    assert.equal(byId['L5.target-entry-absent'].status, 'pass')
    assert.equal(byId.cleanup.status, 'pass')
    assert.equal(receipt.observations.probeToolCount, 1)
    assert.equal(receipt.observations.scenarios.length, 1)
    assert.equal(receipt.observations.scenarios[0].status, 'pass')
    assert.ok(receipt.observations.targetEntries.some(entry => entry.name === 'dsh-gate-hello' && entry.state === 2))
    for (const hook of ['system-prompt/assemble', 'agent/pre-step', 'llm/stream', 'tools/pre-execute', 'tools/execute', 'tools/post-execute', 'tools/result']) assert.ok(receipt.observations.hookEventsSeen.includes(hook), 'missing observed hook ' + hook)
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
  if (runtime === undefined) { t.skip('DSH runtime unavailable: ' + skipReason); return }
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
  if (runtime === undefined) { t.skip('DSH runtime unavailable: ' + skipReason); return }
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

test('integration: unexpected workspace side effect is reported as unexpected-workspace-change', { timeout: 180000 }, async t => {
  if (runtime === undefined) { t.skip('DSH runtime unavailable: ' + skipReason); return }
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
  if (runtime === undefined) { t.skip('DSH runtime unavailable: ' + skipReason); return }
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
  if (runtime === undefined) { t.skip('DSH runtime unavailable: ' + skipReason); return }
  const sandbox = makeSandbox()
  try {
    const result = await verifyPlugin({ input: path.join(FIXTURES, 'incompatible'), runtime, cwd: ROOT, env: sandbox.env, tempParent: sandbox.tempParent, timeoutMs: 120000 })
    const receipt = result.receipt
    assert.equal(receipt.verdict, 'fail')
    assert.equal(receipt.highestLevel, 'L0')
    assert.deepEqual(receipt.declared, { range: '0.2.2-rc.5', peerRanges: null, admitted: false, source: 'dsh-install' })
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


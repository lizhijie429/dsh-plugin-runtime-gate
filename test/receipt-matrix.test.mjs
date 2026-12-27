import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MATRIX_KIND, RECEIPT_KIND, buildMatrix, classifyReceipt, computeReceiptDigest, finalizeReceipt, matrixToMarkdown, receiptSummary, stableStringify, validateReceipt } from '../lib/receipt.mjs'
import { collectReceiptsFromPaths, readRegistry, registryPath, resolveStateDir, statusForPlugin, upsertReceipt } from '../lib/registry.mjs'

function makeReceipt(overrides = {}) {
  const base = {
    schemaVersion: 1,
    kind: RECEIPT_KIND,
    runner: { name: 'dsh-plugin-runtime-gate', version: '0.1.0', profile: 'headless', nodeVersion: 'v24.16.0' },
    subject: { name: 'demo-plugin', version: '1.0.0', enginesDsh: '^0.3.0-rc.4', tarballSha512: 'sha512-demo', filesSha256: 'sha256:abc', fileCount: 3, manifestKind: ['bundle'], sourceType: 'local-dir', packedBy: 'npm-pack' },
    runtime: { dshVersion: '0.3.0-rc.4', platform: 'win32', arch: 'x64', nodeVersion: 'v24.22.3' },
    startedAt: '2026-12-22T10:00:00.000Z',
    durationMs: 1234,
    declared: { range: '^0.3.0-rc.4', peerRanges: null, admitted: true, source: 'dsh-install' },
    verdict: 'pass',
    highestLevel: 'L4',
    checks: [
      { id: 'L1.install', level: 'L1', status: 'pass' },
      { id: 'L2.activate', level: 'L2', status: 'pass' },
      { id: 'L3.loop', level: 'L3', status: 'pass' },
      { id: 'L4.scenario.a', level: 'L4', status: 'pass' },
    ],
    observations: { hookEventsSeen: [], hookCounts: {}, targetEntries: [], probeToolCount: 1, toolResultIsError: false, workspaceChanges: [], mockMainRequests: 2, mockAuxiliaryRequests: 0, scenarios: [] },
    warnings: [],
    summary: { checkCounts: { pass: 4, fail: 0, inconclusive: 0, skip: 0 }, scenarioCount: 0, configuredScenarios: false },
  }
  return finalizeReceipt({ ...base, ...overrides })
}

test('receipt: canonical stringify, digest stability and validation', () => {
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}')
  const receipt = makeReceipt()
  assert.equal(receipt.receiptDigest, computeReceiptDigest(receipt))
  assert.equal(receipt.receiptDigest, makeReceipt().receiptDigest, 'same content must produce the same digest')
  assert.deepEqual(validateReceipt(receipt), { ok: true, errors: [] })
  const tampered = { ...receipt, verdict: 'fail' }
  assert.equal(validateReceipt(tampered).ok, false)
  assert.ok(validateReceipt(tampered).errors.some(message => /digest/i.test(message)))
  assert.equal(validateReceipt({ ...receipt, schemaVersion: 2 }).ok, false)
  const missingSummary = { ...receipt }
  delete missingSummary.summary
  assert.equal(validateReceipt(finalizeReceipt(missingSummary)).ok, false)
  const badDate = finalizeReceipt({ ...receipt, startedAt: 'not-a-date' })
  assert.ok(validateReceipt(badDate).errors.some(message => message.includes('startedAt')))
  const badCheck = finalizeReceipt({ ...receipt, checks: [{ id: 'x', level: 'L9', status: 'maybe' }] })
  assert.equal(validateReceipt(badCheck).ok, false)
  assert.equal(receiptSummary(receipt).checkCounts.pass, 4)
  const validViolations = makeReceipt({ observations: { hookChainViolations: [
    { event: 'tools/pre-execute', phase: 'dispatch', after: 2, rehung: true },
    { event: 'fs/edit-intent', phase: 'lifecycle:session/created', after: 0, rehung: false },
  ] } })
  assert.deepEqual(validateReceipt(validViolations), { ok: true, errors: [] })
  const malformedViolations = [
    { value: 'not-an-array', error: 'must be an array' },
    { value: [null], error: 'must be an object' },
    { value: [{ phase: 'dispatch', after: 1, rehung: true }], error: '.event must be a string' },
    { value: [{ event: 7, phase: 'dispatch', after: 1, rehung: true }], error: '.event must be a string' },
    { value: [{ event: 'tools/pre-execute', after: 1, rehung: true }], error: '.phase must be a string' },
    { value: [{ event: 'tools/pre-execute', phase: null, after: 1, rehung: true }], error: '.phase must be a string' },
    { value: [{ event: 'tools/pre-execute', phase: 'dispatch', rehung: true }], error: '.after must be a non-negative integer' },
    { value: [{ event: 'tools/pre-execute', phase: 'dispatch', after: '1', rehung: true }], error: '.after must be a non-negative integer' },
    { value: [{ event: 'tools/pre-execute', phase: 'dispatch', after: -1, rehung: true }], error: '.after must be a non-negative integer' },
    { value: [{ event: 'tools/pre-execute', phase: 'dispatch', after: 1.5, rehung: true }], error: '.after must be a non-negative integer' },
    { value: [{ event: 'tools/pre-execute', phase: 'dispatch', after: 1, rehung: 'yes' }], error: '.rehung must be a boolean' },
    { value: [{ event: 'tools/pre-execute', phase: 'dispatch', after: 1 }], error: '.rehung must be a boolean' },
  ]
  for (const { value, error } of malformedViolations) {
    const result = validateReceipt(makeReceipt({ observations: { hookChainViolations: value } }))
    assert.equal(result.ok, false, 'malformed violations must be rejected: ' + JSON.stringify(value))
    assert.ok(result.errors.some(message => message.includes('hookChainViolations') && message.includes(error)), JSON.stringify(result.errors))
  }
})

test('receipt: accepts audit fields and matrix keeps declared rejection separate from observed pass', () => {
  const receipt = makeReceipt({
    subject: { name: 'demo-plugin', version: '1.0.0', enginesDsh: '0.2.2-rc.5', peerRanges: null, tarballSha512: 'sha512-demo', filesSha256: 'sha256:abc', fileCount: 3, manifestKind: ['bundle'], sourceType: 'local-dir', packedBy: 'npm-pack', sourceGit: { commit: '0123456789abcdef', dirty: false }, upgradeFrom: { name: 'demo-plugin', version: '0.9.0', tarballSha512: 'sha512-old', filesSha256: 'sha256:old', manifestKind: ['bundle'], admitted: true, exempted: false } },
    declared: { range: '0.2.2-rc.5', peerRanges: null, admitted: false, source: 'dsh-install', exempted: true, exemption: 'temp-exact-version' },
    observations: { hookEventsSeen: ['fs/write-intent'], hookCounts: { 'fs/write-intent': 1 }, targetEntries: [], probeToolCount: 1, toolResultIsError: false, workspaceChanges: [], mockMainRequests: 2, mockAuxiliaryRequests: 0, scenarios: [], companions: [{ name: 'comp', version: '1.0.0', manifestKind: ['plain'], plain: true, clientOnly: false, tarballSha512: 'sha512-c', filesSha256: 'sha256:c', admitted: true, exempted: false, entryActive: true, activeEntries: 1 }], composition: { plugins: [], duplicateInsertIds: [], crossPluginOverrides: [], externalOverrides: [], selfOverrides: [] } },
  })
  assert.deepEqual(validateReceipt(receipt), { ok: true, errors: [] })
  const matrix = buildMatrix([receipt])
  assert.equal(matrix.subjects[0].cells[0].declaredAdmitted, false)
  assert.equal(matrix.subjects[0].cells[0].verdict, 'pass')
  assert.match(matrixToMarkdown(matrix), /rejected \| pass@L4/)
  const bad = makeReceipt({ declared: { range: null, peerRanges: null, admitted: false, source: 'dsh-install', exempted: true, exemption: 'forever' } })
  assert.equal(validateReceipt(bad).ok, false)
  const badCompanions = makeReceipt({ observations: { hookEventsSeen: [], hookCounts: {}, targetEntries: [], probeToolCount: 1, toolResultIsError: false, workspaceChanges: [], mockMainRequests: 2, mockAuxiliaryRequests: 0, scenarios: [], companions: 'nope' } })
  assert.ok(validateReceipt(badCompanions).errors.some(message => /companions/.test(message)))
})
test('receipt: staleness classification covers verified, aged, failed, inconclusive and stale', () => {
  const now = Date.parse('2026-12-23T10:00:00.000Z')
  const receipt = makeReceipt()
  assert.equal(classifyReceipt(receipt, { currentDshVersion: '0.3.0-rc.4', installedVersion: '1.0.0', platform: 'win32', arch: 'x64', maxAgeDays: 7, now }).state, 'verified-scenarios')
  assert.equal(classifyReceipt(makeReceipt({ checks: [{ id: 'L3.loop', level: 'L3', status: 'pass' }], highestLevel: 'L3' }), { now }).state, 'verified-loop')
  assert.equal(classifyReceipt(makeReceipt({ checks: [{ id: 'L1.install', level: 'L1', status: 'pass' }], highestLevel: 'L1' }), { now }).state, 'boot-only')
  assert.equal(classifyReceipt(receipt, { currentDshVersion: '0.3.1', now }).state, 'stale')
  assert.deepEqual(classifyReceipt(receipt, { installedVersion: '2.0.0', now }).reasons, ['plugin-version-changed'])
  assert.deepEqual(classifyReceipt(receipt, { platform: 'linux', arch: 'arm64', now }).reasons, ['platform-mismatch', 'arch-mismatch'])
  assert.equal(classifyReceipt(receipt, { now: Date.parse('2027-01-05T10:00:00.000Z'), maxAgeDays: 7 }).state, 'aged')
  assert.equal(classifyReceipt(makeReceipt({ verdict: 'fail', highestLevel: 'L0' }), { now }).state, 'failed')
  assert.equal(classifyReceipt(makeReceipt({ verdict: 'inconclusive', highestLevel: 'L1' }), { now }).state, 'inconclusive')
})

test('matrix: groups by subject, dedupes tuple by latest time and renders markdown', () => {
  const older = makeReceipt({ startedAt: '2026-12-20T10:00:00.000Z', verdict: 'fail', highestLevel: 'L1' })
  const newer = makeReceipt({ startedAt: '2026-12-22T10:00:00.000Z' })
  const other = makeReceipt({ runtime: { dshVersion: '0.3.1', platform: 'win32', arch: 'x64', nodeVersion: 'v24.22.3' }, startedAt: '2026-12-22T11:00:00.000Z' })
  const matrix = buildMatrix([older, newer, other], { generatedAt: '2026-12-23T00:00:00.000Z' })
  assert.equal(matrix.kind, MATRIX_KIND)
  assert.equal(matrix.subjects.length, 1)
  assert.equal(matrix.subjects[0].cells.length, 2)
  const rc4 = matrix.subjects[0].cells.find(cell => cell.dshVersion === '0.3.0-rc.4')
  assert.equal(rc4.verdict, 'pass')
  assert.equal(rc4.receiptDigest, newer.receiptDigest)
  assert.ok(!('tupleKey' in rc4))
  const tampered = { ...newer, verdict: 'fail' }
  const filtered = buildMatrix([tampered], { generatedAt: '2026-12-23T00:00:00.000Z' })
  assert.equal(filtered.subjects.length, 0, 'tampered receipts must not enter the matrix')
  assert.equal(filtered.warnings.length, 1, 'buildMatrix must report why an invalid receipt was ignored')
  assert.match(filtered.warnings[0], /ignored invalid receipt #1:/)
  const mixed = buildMatrix([newer, tampered], { generatedAt: '2026-12-23T00:00:00.000Z', warnings: ['merge warning'] })
  assert.equal(mixed.subjects.length, 1)
  assert.equal(mixed.warnings.length, 2)
  assert.equal(mixed.warnings[0], 'merge warning')
  assert.match(mixed.warnings[1], /ignored invalid receipt #2:/)
  const filteredMarkdown = matrixToMarkdown(filtered)
  assert.match(filteredMarkdown, /## Warnings/)
  assert.match(filteredMarkdown, /ignored invalid receipt #1:/)
  const mixedMarkdown = matrixToMarkdown(mixed)
  assert.match(mixedMarkdown, /- merge warning/)
  assert.match(mixedMarkdown, /- ignored invalid receipt #2:/)
  const markdown = matrixToMarkdown(matrix)
  assert.match(markdown, /demo-plugin@1\.0\.0/)
  assert.match(markdown, /pass@L4/)
  assert.match(markdown, /0\.3\.1/)
})

test('registry: state dir resolution, upsert replacement, cap and tolerant reads', () => {
  assert.equal(resolveStateDir({ DSH_HOME: 'C:\\dsh-home' }), path.join(path.resolve('C:\\dsh-home'), 'runtime-gate'))
  assert.equal(resolveStateDir({ DSH_HOME: '   ' }), path.join(os.homedir(), '.dsh', 'runtime-gate'))
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-registry-'))
  try {
    const first = makeReceipt({ startedAt: '2026-12-20T10:00:00.000Z' })
    const second = makeReceipt({ subject: { ...first.subject, name: 'other-plugin' }, startedAt: '2026-12-21T10:00:00.000Z' })
    const replacement = makeReceipt({ startedAt: '2026-12-22T10:00:00.000Z' })
    upsertReceipt(stateDir, first)
    upsertReceipt(stateDir, second)
    upsertReceipt(stateDir, replacement)
    const registry = readRegistry(stateDir)
    assert.equal(registry.receipts.length, 2, 'same tuple replaces the earlier receipt')
    assert.equal(registry.receipts[0].receiptDigest, replacement.receiptDigest)
    upsertReceipt(stateDir, makeReceipt({ startedAt: '2026-12-23T10:00:00.000Z', subject: { ...first.subject, name: 'third-plugin' } }), { keepHistory: 2 })
    assert.equal(readRegistry(stateDir).receipts.length, 2)
    const tamperedRegistry = JSON.parse(fs.readFileSync(registryPath(stateDir), 'utf8'))
    tamperedRegistry.receipts[0].verdict = 'fail'
    fs.writeFileSync(registryPath(stateDir), JSON.stringify(tamperedRegistry))
    const tampered = readRegistry(stateDir)
    assert.equal(tampered.receipts.length, 1, 'only the untampered receipt survives a digest check')
    assert.match(tampered.warnings.join(' '), /invalid or tampered/)
    assert.throws(() => upsertReceipt(stateDir, { ...first, verdict: 'fail' }), /refusing to store an invalid receipt/)
    fs.writeFileSync(registryPath(stateDir), '{broken')
    const broken = readRegistry(stateDir)
    assert.equal(broken.receipts.length, 0)
    assert.equal(broken.warnings.length, 1)
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true })
  }
})

test('registry: statusForPlugin matches exact runtime tuple and detects staleness', () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-status-'))
  try {
    const receipt = makeReceipt()
    upsertReceipt(stateDir, receipt)
    const exact = statusForPlugin(stateDir, 'demo-plugin', { currentDshVersion: '0.3.0-rc.4', installedVersion: '1.0.0', platform: 'win32', arch: 'x64', maxAgeDays: 7, now: Date.parse('2026-12-23T10:00:00.000Z') })
    assert.equal(exact.state, 'verified-scenarios')
    assert.equal(exact.receiptCount, 1)
    assert.equal(exact.latest.receiptDigest, receipt.receiptDigest)
    const stale = statusForPlugin(stateDir, 'demo-plugin', { currentDshVersion: '0.3.1', installedVersion: '1.0.0', platform: 'win32', arch: 'x64', maxAgeDays: 7, now: Date.parse('2026-12-23T10:00:00.000Z') })
    assert.equal(stale.state, 'stale')
    assert.ok(stale.reasons.includes('dsh-version-changed'))
    const none = statusForPlugin(stateDir, 'missing-plugin', {})
    assert.equal(none.state, 'unverified')
    assert.deepEqual(none.reasons, ['no-receipt'])
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true })
  }
})

test('registry: collectReceiptsFromPaths scans directories, dedupes and ignores non-receipts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-collect-'))
  try {
    const receipt = makeReceipt()
    fs.mkdirSync(path.join(dir, 'nested'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'nested', 'receipt.json'), JSON.stringify(receipt))
    fs.writeFileSync(path.join(dir, 'duplicate.json'), JSON.stringify(receipt))
    fs.writeFileSync(path.join(dir, 'other.json'), JSON.stringify({ kind: 'something-else' }))
    fs.writeFileSync(path.join(dir, 'broken.json'), '{nope')
    const tampered = { ...receipt, verdict: 'fail' }
    fs.writeFileSync(path.join(dir, 'tampered.json'), JSON.stringify(tampered))
    const collected = collectReceiptsFromPaths([dir])
    assert.equal(collected.receipts.length, 1)
    assert.equal(collected.receipts[0].receiptDigest, receipt.receiptDigest)
    assert.equal(collected.warnings.length, 1)
    assert.match(collected.warnings[0], /invalid or tampered/)
    assert.equal(collectReceiptsFromPaths([path.join(dir, 'empty-missing')]).warnings.length, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

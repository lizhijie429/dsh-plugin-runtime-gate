import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  FS_HOOKS, GENERIC_FS_PROBE_FILE, GENERIC_PROBE_FILE, GENERIC_PROBE_MARKER, MODEL_HOOKS, REQUIRED_HOOKS, REQUIRED_LIFECYCLE_HOOKS, TOOL_HOOKS, WATERFALL_HOOKS,
  diffSnapshots, evaluateGenericGate, evaluateActivation, evaluateScenario, evaluateUninstall,
  matchWorkspacePattern, parseHeadlessEvents, snapshotDirectory, summarizeRunEvents, targetEntries,
} from '../lib/assertions.mjs'

function fullHooks() {
  return Object.fromEntries([...REQUIRED_HOOKS, ...REQUIRED_LIFECYCLE_HOOKS].map(hook => [hook, 1]))
}

function fullEntries() {
  return Object.fromEntries(WATERFALL_HOOKS.map(hook => [hook, 1]))
}

function makeObs(overrides = {}) {
  return {
    hooks: fullHooks(),
    hookEntries: fullEntries(),
    chainTracking: true,
    chainViolations: [],
    hookOrder: [...REQUIRED_HOOKS, ...REQUIRED_LIFECYCLE_HOOKS],
    probeCalls: [{ marker: GENERIC_PROBE_MARKER, filename: GENERIC_PROBE_FILE, callId: 'c1' }],
    toolResults: [{ name: 'gate_probe', callId: 'c1', isError: false }],
    loader: [{ id: 'demo', name: 'demo-plugin', disabled: false, state: 2, missingServices: [] }],
    errors: [],
    nodeVersion: 'v24.22.3',
    platform: 'win32',
    arch: 'x64',
    ...overrides,
  }
}

function makeRun(overrides = {}) {
  const events = overrides.events ?? [
    { type: 'tool_call', callId: 'w1', tool: 'write', input: { file_path: GENERIC_FS_PROBE_FILE, content: 'runtime-gate\n' } },
    { type: 'tool_result', callId: 'w1', status: 'completed', result: 'Created file' },
    { type: 'tool_call', callId: 'e1', tool: 'edit', input: { file_path: GENERIC_FS_PROBE_FILE, old_string: 'runtime-gate', new_string: 'runtime-gate-edited' } },
    { type: 'tool_result', callId: 'e1', status: 'completed', result: 'Edited file' },
    { type: 'tool_call', callId: 'c1', tool: 'gate_probe', input: { marker: GENERIC_PROBE_MARKER } },
    { type: 'tool_result', callId: 'c1', status: 'completed', result: 'gate probe ok' },
    { type: 'final', sessionId: 's1', reason: { kind: 'completed' }, text: 'Done.' },
  ]
  const summary = summarizeRunEvents(events)
  return {
    exitCode: 0, timedOut: false, durationMs: 100, stderr: '',
    events, ...summary,
    observations: makeObs(),
    workspaceChanges: [{ path: GENERIC_PROBE_FILE, kind: 'added' }],
    mockState: { mainRequests: [{ tools: ['write', 'edit', 'gate_probe', 'hello'], systemText: 'system gate prompt' }], missingTools: [], unexpectedRequests: [], auxiliaryRequests: 1 },
    ...overrides,
  }
}

const manifest = { name: 'demo-plugin', version: '1.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }

test('assertions: parses NDJSON events, ignores junk lines and summarises calls', () => {
  const parsed = parseHeadlessEvents('{"type":"text","text":"hi"}\nnot json\n{"type":"final","reason":{"kind":"completed"}}\n[1,2]\n')
  assert.equal(parsed.events.length, 2)
  assert.equal(parsed.invalidLines, 2)
  const summary = summarizeRunEvents(parsed.events)
  assert.equal(summary.finalEvent.reason.kind, 'completed')
})

test('assertions: snapshots diff added/changed/removed and glob matching', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-snap-'))
  try {
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'same')
    fs.writeFileSync(path.join(dir, 'change.txt'), 'old')
    fs.writeFileSync(path.join(dir, 'remove.txt'), 'bye')
    const before = snapshotDirectory(dir)
    fs.writeFileSync(path.join(dir, 'change.txt'), 'new')
    fs.rmSync(path.join(dir, 'remove.txt'))
    fs.mkdirSync(path.join(dir, 'sub'))
    fs.writeFileSync(path.join(dir, 'sub', 'added.txt'), 'new')
    const changes = diffSnapshots(before, snapshotDirectory(dir))
    assert.deepEqual(changes.map(change => change.kind + ':' + change.path), ['changed:change.txt', 'removed:remove.txt', 'added:sub', 'added:sub/added.txt'])
    assert.equal(matchWorkspacePattern('gate-probe-abc.txt', 'gate-probe-*.txt'), true)
    assert.equal(matchWorkspacePattern('./gate-probe-abc.txt', 'gate-probe-*.txt'), true)
    assert.equal(matchWorkspacePattern('nested/gate-probe-abc.txt', 'gate-probe-*.txt'), false)
    assert.equal(matchWorkspacePattern('out/a.txt', 'out/*.txt'), true)
    assert.equal(matchWorkspacePattern('out/a.txt', 'out/**'), true)
    assert.equal(matchWorkspacePattern('literal[1].txt', 'literal[1].txt'), true)
  } finally {
    // Windows can briefly hold directory handles after file writes (indexers,
    // antivirus); retry cleanup instead of turning a transient lock into a flaky
    // test failure.
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

test('assertions: activation distinguishes active, missing, inactive, client-only and env-service-missing', () => {
  assert.equal(evaluateActivation({ observations: makeObs(), manifest, targetName: 'demo-plugin' }).status, 'pass')
  const missing = evaluateActivation({ observations: makeObs({ loader: [] }), manifest, targetName: 'demo-plugin' })
  assert.equal(missing.status, 'fail')
  assert.equal(missing.code, 'entry-missing')
  const clientOnly = evaluateActivation({ observations: makeObs({ loader: [] }), manifest: { ...manifest, dsh: { client: { platform: 'web' } } }, targetName: 'demo-plugin' })
  assert.equal(clientOnly.status, 'inconclusive')
  assert.equal(clientOnly.code, 'client-only-not-covered')
  const inactive = evaluateActivation({ observations: makeObs({ loader: [{ id: 'demo', name: 'demo-plugin', disabled: false, state: 3, missingServices: [] }] }), manifest, targetName: 'demo-plugin' })
  assert.equal(inactive.code, 'entry-inactive')
  const missingService = evaluateActivation({ observations: makeObs({ loader: [{ id: 'demo', name: 'demo-plugin', disabled: false, state: 1, missingServices: ['webServer'] }] }), manifest, targetName: 'demo-plugin' })
  assert.equal(missingService.status, 'inconclusive')
  assert.equal(missingService.code, 'env-service-missing')
  assert.equal(targetEntries(makeObs({ loader: [{ name: 'demo-plugin/sub' }, { name: 'other' }] }), 'demo-plugin').length, 1)
})

test('assertions: generic gate passes with full hooks, probe tool, marker and declared workspace change', () => {
  const checks = evaluateGenericGate({ run: makeRun(), observations: makeObs(), manifest, targetName: 'demo-plugin' })
  assert.ok(checks.every(item => item.status === 'pass'), JSON.stringify(checks.filter(item => item.status !== 'pass')))
  assert.deepEqual(checks.map(item => item.id), ['L2.activate', 'L3.loop', 'L3.probe-tool', 'L3.fs-chain', 'L3.hook-chain', 'L3.lifecycle', 'L3.workspace', 'L3.runtime-errors'])
})

test('assertions: generic gate reports swallowed next, missing probe, probe error and unexpected file', () => {
  const hooks = fullHooks(); delete hooks['tools/pre-execute']
  const missingHook = evaluateGenericGate({ run: makeRun(), observations: makeObs({ hooks }), manifest, targetName: 'demo-plugin' })
  const hookCheck = missingHook.find(item => item.id === 'L3.hook-chain')
  assert.equal(hookCheck.status, 'fail')
  assert.equal(hookCheck.code, 'hook-chain-broken')
  assert.match(hookCheck.message, /tools\/pre-execute/)

  const noCallRun = makeRun({ events: [{ type: 'final', reason: { kind: 'completed' }, text: 'no tool' }] })
  const noProbe = evaluateGenericGate({ run: noCallRun, observations: makeObs({ probeCalls: [] }), manifest, targetName: 'demo-plugin' }).find(item => item.id === 'L3.probe-tool')
  assert.equal(noProbe.code, 'probe-tool-not-called')

  const errorRun = makeRun({ events: [{ type: 'tool_call', callId: 'c1', tool: 'gate_probe', input: { marker: GENERIC_PROBE_MARKER } }, { type: 'tool_result', callId: 'c1', status: 'error', result: 'failed' }, { type: 'final', reason: { kind: 'completed' }, text: 'done' }] })
  const probeError = evaluateGenericGate({ run: errorRun, observations: makeObs(), manifest, targetName: 'demo-plugin' }).find(item => item.id === 'L3.probe-tool')
  assert.equal(probeError.code, 'probe-tool-error')

  const extraFile = makeRun({ workspaceChanges: [{ path: GENERIC_PROBE_FILE, kind: 'added' }, { path: 'sneaky.txt', kind: 'added' }] })
  const workspace = evaluateGenericGate({ run: extraFile, observations: makeObs(), manifest, targetName: 'demo-plugin' }).find(item => item.id === 'L3.workspace')
  assert.equal(workspace.code, 'unexpected-workspace-change')
  assert.match(workspace.message, /sneaky\.txt/)

  const noMarker = makeRun({ workspaceChanges: [] })
  assert.equal(evaluateGenericGate({ run: noMarker, observations: makeObs(), manifest, targetName: 'demo-plugin' }).find(item => item.id === 'L3.workspace').code, 'probe-marker-missing')
})

test('assertions: waterfall entry and tail sentinels must both arrive and balance', () => {
  const missingEntry = fullEntries()
  delete missingEntry['tools/pre-execute']
  const noEntry = evaluateGenericGate({ run: makeRun(), observations: makeObs({ hookEntries: missingEntry }), manifest, targetName: 'demo-plugin' }).find(item => item.id === 'L3.hook-chain')
  assert.equal(noEntry.status, 'fail')
  assert.equal(noEntry.code, 'hook-chain-broken')
  assert.match(noEntry.message, /tools\/pre-execute/)
  assert.ok(noEntry.evidence.missing.includes('tools/pre-execute'))

  const swallowed = fullEntries()
  swallowed['fs/edit-intent'] = 2
  const unbalanced = evaluateGenericGate({ run: makeRun(), observations: makeObs({ hookEntries: swallowed }), manifest, targetName: 'demo-plugin' }).find(item => item.id === 'L3.hook-chain')
  assert.equal(unbalanced.status, 'fail')
  assert.ok(unbalanced.evidence.unbalanced.includes('fs/edit-intent'), 'entry count above tail count means a listener swallowed next()')

  const late = evaluateGenericGate({
    run: makeRun(),
    observations: makeObs({ chainViolations: [{ event: 'tools/pre-execute', phase: 'dispatch', after: 1, rehung: true }] }),
    manifest,
    targetName: 'demo-plugin',
  }).find(item => item.id === 'L3.hook-chain')
  assert.equal(late.status, 'fail', 'a listener appended after the tail must fail even when counts still balance')
  assert.equal(late.code, 'hook-chain-broken')
  assert.match(late.message, /registered after the tail sentinel/)
  assert.deepEqual(late.evidence.violations.map(item => item.event), ['tools/pre-execute'])

  const noIntrospection = evaluateGenericGate({
    run: makeRun(),
    observations: makeObs({ chainTracking: false }),
    manifest,
    targetName: 'demo-plugin',
  }).find(item => item.id === 'L3.hook-chain')
  assert.equal(noIntrospection.status, 'fail')
  assert.equal(noIntrospection.evidence.trackingUnavailable, true)
  assert.match(noIntrospection.message, /introspection was unavailable/)
})

test('assertions: generic gate reports missing fs hook, missing lifecycle event and fs tool failure', () => {
  const hooks = fullHooks(); delete hooks['fs/write-intent']
  const missingFs = evaluateGenericGate({ run: makeRun(), observations: makeObs({ hooks }), manifest, targetName: 'demo-plugin' })
  assert.equal(missingFs.find(item => item.id === 'L3.hook-chain').status, 'fail')
  const fsCheck = missingFs.find(item => item.id === 'L3.fs-chain')
  assert.equal(fsCheck.status, 'fail')
  assert.equal(fsCheck.code, 'fs-hook-chain-broken')

  const lifecycle = fullHooks(); delete lifecycle['agent/turn-stopping']
  const missingLifecycle = evaluateGenericGate({ run: makeRun(), observations: makeObs({ hooks: lifecycle }), manifest, targetName: 'demo-plugin' }).find(item => item.id === 'L3.lifecycle')
  assert.equal(missingLifecycle.status, 'fail')
  assert.equal(missingLifecycle.code, 'lifecycle-event-missing')
  assert.match(missingLifecycle.message, /agent\/turn-stopping/)

  const runWithoutWrite = makeRun({ events: [
    { type: 'tool_call', callId: 'e1', tool: 'edit', input: { file_path: GENERIC_FS_PROBE_FILE, old_string: 'a', new_string: 'b' } },
    { type: 'tool_result', callId: 'e1', status: 'completed', result: 'Edited file' },
    { type: 'tool_call', callId: 'c1', tool: 'gate_probe', input: { marker: GENERIC_PROBE_MARKER } },
    { type: 'tool_result', callId: 'c1', status: 'completed', result: 'gate probe ok' },
    { type: 'final', reason: { kind: 'completed' }, text: 'Done.' },
  ], mockState: { mainRequests: [{ tools: ['edit', 'gate_probe'], systemText: 'system' }], missingTools: [{ index: 0, tool: 'write' }], unexpectedRequests: [], auxiliaryRequests: 1 } })
  const fsTool = evaluateGenericGate({ run: runWithoutWrite, observations: makeObs(), manifest, targetName: 'demo-plugin' }).find(item => item.id === 'L3.fs-chain')
  assert.equal(fsTool.status, 'fail')
  assert.equal(fsTool.code, 'fs-tool-missing')
})

test('assertions: companion entries are checked at L2 when --with companions are supplied', () => {
  const obs = makeObs({ loader: [{ id: 'demo', name: 'demo-plugin', disabled: false, state: 2, missingServices: [] }, { id: 'runtime-gate-companion-1', name: 'companion-plugin', disabled: false, state: 2, missingServices: [] }] })
  const passed = evaluateGenericGate({ run: makeRun(), observations: obs, manifest, targetName: 'demo-plugin', companions: [{ name: 'companion-plugin', clientOnly: false }] })
  assert.equal(passed.find(item => item.id === 'L2.companions').status, 'pass')
  const missing = evaluateGenericGate({ run: makeRun(), observations: makeObs(), manifest, targetName: 'demo-plugin', companions: [{ name: 'companion-plugin', clientOnly: false }] })
  assert.equal(missing.find(item => item.id === 'L2.companions').status, 'fail')
  assert.equal(missing.find(item => item.id === 'L2.companions').code, 'companion-entry-inactive')
  const clientOnly = evaluateGenericGate({ run: makeRun(), observations: makeObs(), manifest, targetName: 'demo-plugin', companions: [{ name: 'ui-plugin', clientOnly: true }] })
  assert.equal(clientOnly.find(item => item.id === 'L2.companions').status, 'pass')
})
test('assertions: scenario expectations pass and pinpoint mismatches', () => {
  const scenario = {
    name: 'hello', prompt: 'p', timeoutSec: undefined,
    llm: [{ kind: 'tool', tool: 'hello', input: { name: 'Ada' } }, { kind: 'text', text: 'Done.' }],
    expect: { toolsAvailable: ['hello', 'gate_probe'], toolCalls: [{ name: 'hello', status: 'ok', input: { name: 'Ada' } }], toolResultContains: 'Hello, Ada', systemPromptContains: ['gate'], workspaceChanges: ['out/*.txt'], exitCode: 0, finalTextContains: 'Done.' },
  }
  const events = [
    { type: 'tool_call', callId: 'h1', tool: 'hello', input: { name: 'Ada' } },
    { type: 'tool_result', callId: 'h1', status: 'completed', result: 'Hello, Ada' },
    { type: 'final', reason: { kind: 'completed' }, text: 'Done.' },
  ]
  const goodRun = makeRun({ events, workspaceChanges: [{ path: 'out/result.txt', kind: 'added' }] })
  const good = evaluateScenario({ scenario, run: goodRun, observations: makeObs(), mockState: goodRun.mockState })
  assert.ok(good.every(item => item.status === 'pass'), JSON.stringify(good.filter(item => item.status !== 'pass')))

  const badRun = makeRun({ exitCode: 7, events: [{ type: 'final', reason: { kind: 'error' }, text: 'Nope' }], workspaceChanges: [{ path: 'out/result.txt', kind: 'added' }, { path: 'secret.txt', kind: 'added' }], mockState: { mainRequests: [{ tools: ['hello'], systemText: 'no match' }], missingTools: [{ index: 0 }], unexpectedRequests: [{ index: 1 }] } })
  const failed = evaluateScenario({ scenario, run: badRun, observations: makeObs(), mockState: badRun.mockState })
  const byId = Object.fromEntries(failed.map(item => [item.id, item]))
  assert.equal(byId['L4.scenario.hello.exit'].code, 'scenario-assertion-failed')
  assert.equal(byId['L4.scenario.hello.tools-available'].code, 'scenario-tool-missing')
  assert.equal(byId['L4.scenario.hello.system-prompt'].status, 'fail')
  assert.equal(byId['L4.scenario.hello.tool-calls'].status, 'fail')
  assert.equal(byId['L4.scenario.hello.workspace'].code, 'unexpected-workspace-change')
  assert.equal(byId['L4.scenario.hello.mock-script'].status, 'fail')
})

test('assertions: uninstall confirms boot without target entries', () => {
  const run = makeRun({ events: [{ type: 'final', reason: { kind: 'completed' }, text: 'ok' }], workspaceChanges: [], observations: makeObs({ loader: [{ name: 'dsh-runtime-gate-probe', state: 2, disabled: false }], hooks: fullHooks() }) })
  const ok = evaluateUninstall({ run, observations: run.observations, targetName: 'demo-plugin' })
  assert.ok(ok.every(item => item.status === 'pass'))
  const residual = evaluateUninstall({ run, observations: makeObs(), targetName: 'demo-plugin' })
  assert.equal(residual.find(item => item.id === 'L5.target-entry-absent').status, 'fail')
})


test('assertions: generic gate accepts only author-declared activation workspace changes', () => {
  const run = makeRun({
    workspaceChanges: [
      { path: GENERIC_PROBE_FILE, kind: 'added' },
      { path: '.gitignore', kind: 'added' },
      { path: 'tmp', kind: 'added' },
    ],
  })
  const undeclared = evaluateGenericGate({ run, observations: makeObs(), manifest, targetName: 'demo-plugin' }).find(item => item.id === 'L3.workspace')
  assert.equal(undeclared.status, 'fail')
  assert.equal(undeclared.code, 'unexpected-workspace-change')
  const declared = evaluateGenericGate({ run, observations: makeObs(), manifest, targetName: 'demo-plugin', allowedWorkspaceChanges: ['.gitignore', 'tmp'] }).find(item => item.id === 'L3.workspace')
  assert.equal(declared.status, 'pass')
  assert.deepEqual(declared.evidence.expectedAllowed, [GENERIC_PROBE_FILE, '.gitignore', 'tmp'])
  const partial = evaluateGenericGate({ run, observations: makeObs(), manifest, targetName: 'demo-plugin', allowedWorkspaceChanges: ['.gitignore'] }).find(item => item.id === 'L3.workspace')
  assert.equal(partial.status, 'fail')
  assert.match(partial.message, /tmp/)
})
test('assertions: a text-only scenario only requires hooks it can reach', () => {
  const scenario = {
    name: 'text only', prompt: 'p', timeoutSec: undefined,
    llm: [{ kind: 'text', text: 'Done.' }],
    expect: { toolsAvailable: [], toolCalls: [], toolResultContains: undefined, systemPromptContains: [], workspaceChanges: ['tmp'], exitCode: 0, finalTextContains: 'Done.' },
  }
  const run = makeRun({ events: [{ type: 'final', reason: { kind: 'completed' }, text: 'Done.' }], workspaceChanges: [{ path: 'tmp', kind: 'added' }] })
  const observations = makeObs({ hooks: { 'system-prompt/assemble': 1, 'agent/pre-step': 1, 'agent/request': 1, 'llm/stream': 1 } })
  const checks = evaluateScenario({ scenario, run, observations, mockState: run.mockState })
  const hookCheck = checks.find(item => item.id === 'L4.scenario.text only.hook-chain')
  assert.equal(hookCheck.status, 'pass')
  assert.deepEqual(hookCheck.evidence.required, ['system-prompt/assemble', 'agent/pre-step', 'agent/request', 'llm/stream'])
  const missingModelHook = evaluateScenario({ scenario, run, observations: makeObs({ hooks: { 'system-prompt/assemble': 1 } }), mockState: run.mockState }).find(item => item.id === 'L4.scenario.text only.hook-chain')
  assert.equal(missingModelHook.status, 'fail')
  assert.match(missingModelHook.message, /agent\/pre-step/)
})
test('assertions: a declared child glob allows the parent directory entry it creates', () => {
  const changes = [
    { path: GENERIC_PROBE_FILE, kind: 'added' },
    { path: 'out', kind: 'added', directory: true },
    { path: 'out/report.txt', kind: 'added' },
  ]
  const run = makeRun({ workspaceChanges: changes })
  const generic = evaluateGenericGate({ run, observations: makeObs(), manifest, targetName: 'demo-plugin', allowedWorkspaceChanges: ['out/*.txt'] }).find(item => item.id === 'L3.workspace')
  assert.equal(generic.status, 'pass', generic.message)

  const scenario = {
    name: 'dir glob', prompt: 'p', timeoutSec: undefined,
    llm: [{ kind: 'text', text: 'Done.' }],
    expect: { toolsAvailable: [], toolCalls: [], toolResultContains: undefined, systemPromptContains: [], workspaceChanges: ['out/*.txt'], exitCode: 0, finalTextContains: 'Done.' },
  }
  const scenarioRun = makeRun({
    events: [{ type: 'final', reason: { kind: 'completed' }, text: 'Done.' }],
    workspaceChanges: [{ path: 'out', kind: 'added', directory: true }, { path: 'out/report.txt', kind: 'added' }],
  })
  const observations = makeObs({ hooks: { 'system-prompt/assemble': 1, 'agent/pre-step': 1, 'agent/request': 1, 'llm/stream': 1 } })
  const check = evaluateScenario({ scenario, run: scenarioRun, observations, mockState: scenarioRun.mockState }).find(item => item.id === 'L4.scenario.dir glob.workspace')
  assert.equal(check.status, 'pass', check.message)

  const unexpectedRun = makeRun({
    events: [{ type: 'final', reason: { kind: 'completed' }, text: 'Done.' }],
    workspaceChanges: [{ path: 'out', kind: 'added', directory: true }, { path: 'out/secret.bin', kind: 'added' }],
  })
  const failed = evaluateScenario({ scenario, run: unexpectedRun, observations, mockState: unexpectedRun.mockState }).find(item => item.id === 'L4.scenario.dir glob.workspace')
  assert.equal(failed.status, 'fail')
  assert.match(failed.message, /out\/secret\.bin/)
})

test('assertions: missing probe observations include the DSH stderr diagnostic', () => {
  const run = makeRun({ stderr: 'dsh: fatal uncaught exception: Error: failed to parse overlay /tmp/bad.yml: Unexpected scalar' })
  const check = evaluateGenericGate({ run, observations: undefined, manifest, targetName: 'demo-plugin' }).find(item => item.id === 'L2.activate')
  assert.equal(check.status, 'fail')
  assert.equal(check.code, 'probe-observations-missing')
  assert.match(check.message, /failed to parse overlay/)
})

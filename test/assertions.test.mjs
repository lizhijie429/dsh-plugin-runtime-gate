import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  GENERIC_PROBE_FILE, GENERIC_PROBE_MARKER, REQUIRED_HOOKS,
  diffSnapshots, evaluateGenericGate, evaluateActivation, evaluateScenario, evaluateUninstall,
  matchWorkspacePattern, parseHeadlessEvents, snapshotDirectory, summarizeRunEvents, targetEntries,
} from '../lib/assertions.mjs'

function fullHooks() {
  return Object.fromEntries(REQUIRED_HOOKS.map(hook => [hook, 1]))
}

function makeObs(overrides = {}) {
  return {
    hooks: fullHooks(),
    hookOrder: [...REQUIRED_HOOKS],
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
    mockState: { mainRequests: [{ tools: ['gate_probe', 'hello'], systemText: 'system gate prompt' }], missingTools: [], unexpectedRequests: [], auxiliaryRequests: 1 },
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
    fs.rmSync(dir, { recursive: true, force: true })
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
  assert.deepEqual(checks.map(item => item.id), ['L2.activate', 'L3.loop', 'L3.probe-tool', 'L3.hook-chain', 'L3.workspace', 'L3.runtime-errors'])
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
  const observations = makeObs({ hooks: { 'system-prompt/assemble': 1, 'agent/pre-step': 1, 'llm/stream': 1 } })
  const checks = evaluateScenario({ scenario, run, observations, mockState: run.mockState })
  const hookCheck = checks.find(item => item.id === 'L4.scenario.text only.hook-chain')
  assert.equal(hookCheck.status, 'pass')
  assert.deepEqual(hookCheck.evidence.required, ['system-prompt/assemble', 'agent/pre-step', 'llm/stream'])
  const missingModelHook = evaluateScenario({ scenario, run, observations: makeObs({ hooks: { 'system-prompt/assemble': 1 } }), mockState: run.mockState }).find(item => item.id === 'L4.scenario.text only.hook-chain')
  assert.equal(missingModelHook.status, 'fail')
  assert.match(missingModelHook.message, /agent\/pre-step/)
})
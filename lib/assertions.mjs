/** Pure assertion helpers over one headless run + probe observations. */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const MODEL_HOOKS = Object.freeze([
  'system-prompt/assemble',
  'agent/pre-step',
  'agent/request',
  'llm/stream',
])

export const TOOL_HOOKS = Object.freeze([
  'tools/pre-execute',
  'tools/execute',
  'tools/post-execute',
  'tools/result',
])

export const FS_HOOKS = Object.freeze([
  'fs/write-intent',
  'fs/edit-intent',
])

/** Stable lifecycle observers recorded by the probe (emit/serial, no next()). */
export const LIFECYCLE_HOOKS = Object.freeze([
  'session/created',
  'session/event',
  'session/flush',
  'session/disposed',
  'agent/created',
  'agent/status',
  'agent/inbox/inserted',
  'agent/inbox/claimed',
  'agent/assistant-stream',
  'agent/turn-stopping',
  'agent/disposed',
])

export const WORKSPACE_HOOKS = Object.freeze(['working-directory/access'])

/** Waterfalls/observers the generic harness exercises: prompt/agent/LLM, tools, fs write/edit, cwd access. */
export const REQUIRED_HOOKS = Object.freeze([...MODEL_HOOKS, ...TOOL_HOOKS, ...FS_HOOKS, ...WORKSPACE_HOOKS])

/**
 * Required hooks that are Cordis waterfalls. The probe installs an entry
 * sentinel (`{ prepend: true }`) and a tail sentinel for each. `tools/result`
 * and the lifecycle observers are emit/serial and have only a tail observer.
 */
export const WATERFALL_HOOKS = Object.freeze([
  ...MODEL_HOOKS,
  ...TOOL_HOOKS.filter(hook => hook !== 'tools/result'),
  ...FS_HOOKS,
  ...WORKSPACE_HOOKS,
])

/** Stable lifecycle events emitted during a successful headless run. */
export const REQUIRED_LIFECYCLE_HOOKS = LIFECYCLE_HOOKS

export const GENERIC_PROBE_MARKER = 'runtime-gate'
export const GENERIC_PROBE_FILE = 'gate-probe-' + GENERIC_PROBE_MARKER + '.txt'
export const GENERIC_FS_PROBE_FILE = 'gate-fs-probe.txt'
export const GENERIC_HARNESS_TOOLS = Object.freeze(['write', 'edit', 'gate_probe'])

export function parseHeadlessEvents(stdout) {
  const events = []
  let invalidLines = 0
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    try {
      const value = JSON.parse(trimmed)
      if (value !== null && typeof value === 'object' && typeof value.type === 'string') events.push(value)
      else invalidLines += 1
    } catch {
      invalidLines += 1
    }
  }
  return { events, invalidLines }
}

export function summarizeRunEvents(events) {
  const toolCalls = []
  const toolResults = []
  let finalEvent
  for (const event of events) {
    if (event.type === 'tool_call') toolCalls.push({ callId: event.callId, tool: event.tool, input: event.input })
    else if (event.type === 'tool_result') toolResults.push({ callId: event.callId, status: event.status, result: event.result, error: event.error })
    else if (event.type === 'final') finalEvent = event
  }
  return { toolCalls, toolResults, finalEvent }
}

export function snapshotDirectory(root) {
  const map = new Map()
  function walk(dir, relative) {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const rel = relative === '' ? entry.name : relative + '/' + entry.name
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        map.set(rel + '/', { type: 'dir' })
        walk(full, rel)
      } else if (entry.isSymbolicLink()) {
        let target = ''
        try { target = fs.readlinkSync(full) } catch {}
        map.set(rel, { type: 'symlink', target })
      } else if (entry.isFile()) {
        try {
          const data = fs.readFileSync(full)
          map.set(rel, { type: 'file', size: data.length, sha256: createHash('sha256').update(data).digest('hex') })
        } catch {
          map.set(rel, { type: 'unreadable' })
        }
      }
    }
  }
  walk(path.resolve(root), '')
  return map
}

export function diffSnapshots(before, after) {
  const changes = []
  for (const [rel, value] of after) {
    const old = before.get(rel)
    if (old === undefined) {
      const change = { path: rel.replace(/\/$/, ''), kind: 'added' }
      if (value.type === 'dir') change.directory = true
      changes.push(change)
      continue
    }
    if (JSON.stringify(old) !== JSON.stringify(value)) {
      const change = { path: rel.replace(/\/$/, ''), kind: 'changed' }
      if (value.type === 'dir') change.directory = true
      changes.push(change)
    }
  }
  for (const rel of before.keys()) {
    if (!after.has(rel)) {
      const change = { path: rel.replace(/\/$/, ''), kind: 'removed' }
      if (before.get(rel)?.type === 'dir') change.directory = true
      changes.push(change)
    }
  }
  changes.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  return changes
}

/** Match a workspace-relative path against an exact glob with * and ?. */
export function matchWorkspacePattern(relativePath, pattern) {
  const value = String(relativePath ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '')
  const glob = String(pattern ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '')
  if (glob === '') return false
  let source = '^'
  for (const ch of glob) {
    if (ch === '*') source += '.*'
    else if (ch === '?') source += '.'
    else source += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  source += '$'
  return new RegExp(source).test(value)
}

/**
 * Whether one observed workspace change is covered by the declared patterns.
 * A newly created/removed directory is the container of its children; when a
 * declaration like out/*.txt or out/** allows a child, the parent directory
 * entry emitted by snapshotDirectory is not an undeclared side effect.
 */
export function isAllowedWorkspaceChange(change, changes, patterns) {
  const list = Array.isArray(patterns) ? patterns : []
  if (list.some(pattern => matchWorkspacePattern(change?.path, pattern))) return true
  const prefix = String(change?.path ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '') + '/'
  if (prefix === '/') return false
  const hasDescendant = (Array.isArray(changes) ? changes : []).some(other => {
    if (other === change || typeof other?.path !== 'string') return false
    const otherPath = other.path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '')
    return otherPath.startsWith(prefix)
  })
  if (!hasDescendant) return false
  // Newer snapshots carry directory: true. For older/mocked change records
  // without that flag, a path that is a strict prefix of another change is
  // still treated as its container.
  if (change?.directory === false) return false
  return (Array.isArray(changes) ? changes : []).some(other => {
    if (other === change || typeof other?.path !== 'string') return false
    const otherPath = other.path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '')
    return otherPath.startsWith(prefix) && list.some(pattern => matchWorkspacePattern(otherPath, pattern))
  })
}

function deepSubset(expected, actual) {
  if (expected === actual) return true
  if (expected === null || typeof expected !== 'object') return false
  if (actual === null || typeof actual !== 'object') return false
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length < expected.length) return false
    return expected.every((item, index) => deepSubset(item, actual[index]))
  }
  return Object.keys(expected).every(key => deepSubset(expected[key], actual[key]))
}

function check(id, level, pass, { code, message, evidence } = {}) {
  const row = { id, level, status: pass ? 'pass' : 'fail' }
  if (!pass && code !== undefined) row.code = code
  if (message !== undefined) row.message = message
  if (evidence !== undefined) row.evidence = evidence
  return row
}

export function observationsFrom(observations) {
  if (observations === null || typeof observations !== 'object') return undefined
  return {
    hooks: observations.hooks !== null && typeof observations.hooks === 'object' ? observations.hooks : {},
    hookEntries: observations.hookEntries !== null && typeof observations.hookEntries === 'object' ? observations.hookEntries : {},
    chainTracking: observations.chainTracking === true ? true : observations.chainTracking === false ? false : null,
    chainViolations: Array.isArray(observations.chainViolations) ? observations.chainViolations : [],
    hookOrder: Array.isArray(observations.hookOrder) ? observations.hookOrder : [],
    probeCalls: Array.isArray(observations.probeCalls) ? observations.probeCalls : [],
    toolResults: Array.isArray(observations.toolResults) ? observations.toolResults : [],
    loader: Array.isArray(observations.loader) ? observations.loader : [],
    errors: Array.isArray(observations.errors) ? observations.errors : [],
    nodeVersion: typeof observations.nodeVersion === 'string' ? observations.nodeVersion : null,
    platform: typeof observations.platform === 'string' ? observations.platform : null,
    arch: typeof observations.arch === 'string' ? observations.arch : null,
    loaderError: typeof observations.loaderError === 'string' ? observations.loaderError : undefined,
  }
}

export function targetEntries(observations, targetName) {
  const entries = observations?.loader ?? []
  return entries.filter(entry => typeof entry.name === 'string' && (entry.name === targetName || entry.name.startsWith(targetName + '/')))
}

export function evaluateActivation({ observations, manifest, targetName }) {
  if (observations === undefined) {
    return { status: 'fail', code: 'probe-observations-missing', message: 'probe observations were not written; cannot confirm loader activation', entries: [] }
  }
  const entries = targetEntries(observations, targetName)
  if (entries.length === 0) {
    const hasClient = manifest?.dsh?.client !== undefined
    if (hasClient) {
      return { status: 'inconclusive', code: 'client-only-not-covered', message: 'no host loader entry for ' + targetName + '; client-only behavior is outside the headless gate', entries: [] }
    }
    return { status: 'fail', code: 'entry-missing', message: 'no loader entry named ' + targetName + ' activated in the temporary headless profile', entries: [] }
  }
  const inactive = entries.filter(entry => entry.disabled === true || entry.state !== 2)
  if (inactive.length === 0) return { status: 'pass', entries }
  const missing = [...new Set(inactive.flatMap(entry => Array.isArray(entry.missingServices) ? entry.missingServices : []))]
  if (missing.length > 0) {
    return { status: 'inconclusive', code: 'env-service-missing', message: 'target entry is waiting for services not composed in the headless profile: ' + missing.join(', '), entries, missingServices: missing }
  }
  return { status: 'fail', code: 'entry-inactive', message: 'target loader entry exists but is disabled or not active', entries }
}

export function evaluateHookChain(observations, requiredHooks = REQUIRED_HOOKS) {
  if (observations === undefined) return { pass: false, missing: [...requiredHooks], unbalanced: [], violations: [], trackingUnavailable: false, counts: {}, entryCounts: {} }
  const counts = observations.hooks ?? {}
  const entryCounts = observations.hookEntries ?? {}
  const tailMissing = requiredHooks.filter(hook => !(Number(counts[hook]) >= 1))
  const waterfallRequired = requiredHooks.filter(hook => WATERFALL_HOOKS.includes(hook))
  const entryMissing = waterfallRequired.filter(hook => !(Number(entryCounts[hook]) >= 1))
  const unbalanced = waterfallRequired.filter(hook => Number(entryCounts[hook]) >= 1 && Number(counts[hook]) >= 1 && Number(entryCounts[hook]) !== Number(counts[hook]))
  const missing = [...new Set([...tailMissing, ...entryMissing, ...unbalanced])]
  const violations = (Array.isArray(observations.chainViolations) ? observations.chainViolations : [])
    .filter(item => item !== null && typeof item === 'object' && requiredHooks.includes(item.event))
  const trackingUnavailable = waterfallRequired.length > 0 && observations.chainTracking !== true
  return {
    pass: missing.length === 0 && violations.length === 0 && !trackingUnavailable,
    missing,
    unbalanced,
    violations,
    trackingUnavailable,
    counts,
    entryCounts,
  }
}

export function evaluateGenericGate({ run, observations, manifest, targetName, allowedWorkspaceChanges = [], companions = [] }) {
  const checks = []
  const activation = evaluateActivation({ observations, manifest, targetName })
  let activationMessage = activation.message
  if (activation.status !== 'pass' && activation.code === 'probe-observations-missing' && typeof run?.stderr === 'string' && run.stderr.trim() !== '') {
    activationMessage += '; dsh stderr: ' + run.stderr.replace(/\s+/g, ' ').trim().slice(0, 400)
  }
  if (activation.status === 'pass') checks.push(check('L2.activate', 'L2', true, { evidence: { entries: activation.entries } }))
  else if (activation.status === 'inconclusive') {
    checks.push({ id: 'L2.activate', level: 'L2', status: 'inconclusive', code: activation.code, message: activationMessage, evidence: { entries: activation.entries } })
  } else checks.push(check('L2.activate', 'L2', false, { code: activation.code, message: activationMessage, evidence: { entries: activation.entries } }))

  if (Array.isArray(companions) && companions.length > 0) {
    const rows = companions.map(companion => {
      const entries = targetEntries(observations, companion.name)
      const active = entries.filter(entry => entry.disabled !== true && entry.state === 2)
      const required = companion.clientOnly !== true
      const pass = !required || active.length > 0
      return { name: companion.name, required, entries, active, pass }
    })
    const bad = rows.filter(row => !row.pass)
    checks.push(check('L2.companions', 'L2', bad.length === 0, {
      code: 'companion-entry-inactive',
      message: bad.length === 0 ? undefined : 'companion plugin entries did not activate: ' + bad.map(row => row.name).join(', '),
      evidence: { companions: rows.map(row => ({ name: row.name, required: row.required, active: row.active.length, entries: row.entries })) },
    }))
  }

  const summary = summarizeRunEvents(run.events)
  const loopPass = run.exitCode === 0 && !run.timedOut && summary.finalEvent?.type === 'final' && summary.finalEvent.reason?.kind === 'completed'
  checks.push(check('L3.loop', 'L3', loopPass, {
    code: run.timedOut ? 'loop-timeout' : 'loop-failed',
    message: loopPass ? undefined : (run.timedOut ? 'headless agent loop timed out' : 'headless agent loop did not complete cleanly (exit ' + String(run.exitCode) + ')'),
    evidence: { exitCode: run.exitCode, durationMs: run.durationMs, finalReason: summary.finalEvent?.reason?.kind ?? null },
  }))

  const probeCalls = summary.toolCalls.filter(call => call.tool === 'gate_probe')
  const probeResults = summary.toolResults.filter(result => probeCalls.some(call => call.callId === result.callId))
  const mockMissing = run.mockState?.missingTools ?? []
  const mockUnexpected = run.mockState?.unexpectedRequests ?? []
  const missingProbeTools = mockMissing.filter(item => item.tool === 'gate_probe')
  const probeOk = probeCalls.length === 1
    && probeCalls[0].input?.marker === GENERIC_PROBE_MARKER
    && probeResults.length === 1
    && probeResults[0].status === 'completed'
    && observations?.probeCalls?.length === 1
    && missingProbeTools.length === 0
    && mockUnexpected.length === 0
  let probeCode
  if (!probeOk) {
    if (missingProbeTools.length > 0 || mockUnexpected.length > 0) probeCode = 'unexpected-model-request'
    else if (probeCalls.length === 0) probeCode = 'probe-tool-not-called'
    else if (probeResults.some(result => result.status !== 'completed')) probeCode = 'probe-tool-error'
    else probeCode = 'probe-tool-assertion-failed'
  }
  checks.push(check('L3.probe-tool', 'L3', probeOk, {
    code: probeCode,
    message: probeOk ? undefined : 'gate_probe round-trip did not complete exactly once with a successful result',
    evidence: { calls: probeCalls.length, results: probeResults.map(r => r.status), probeCallsRecorded: observations?.probeCalls?.length ?? 0, missingTools: mockMissing, unexpectedRequests: mockUnexpected },
  }))

  const fsChainOk = summary.toolCalls.some(call => call.tool === 'write' && summary.toolResults.some(result => result.callId === call.callId && result.status === 'completed'))
    && summary.toolCalls.some(call => call.tool === 'edit' && summary.toolResults.some(result => result.callId === call.callId && result.status === 'completed'))
  const fsHookResult = evaluateHookChain(observations, FS_HOOKS)
  const fsToolMissing = mockMissing.some(item => item.tool === 'write' || item.tool === 'edit')
  const fsLeftover = (run.workspaceChanges ?? []).some(change => change.path === GENERIC_FS_PROBE_FILE)
  const fsPass = fsChainOk && fsHookResult.pass && !fsLeftover
  const fsCode = fsToolMissing ? 'fs-tool-missing' : !fsChainOk ? 'fs-tool-error' : !fsHookResult.pass ? 'fs-hook-chain-broken' : fsLeftover ? 'fs-probe-leftover' : undefined
  checks.push(check('L3.fs-chain', 'L3', fsPass, {
    code: fsCode,
    message: fsPass ? undefined : 'the built-in write/edit harness did not complete through fs/write-intent and fs/edit-intent' + (fsLeftover ? ' and left ' + GENERIC_FS_PROBE_FILE + ' behind' : ''),
    evidence: { toolsCompleted: fsChainOk, missingFsHooks: fsHookResult.missing, writeCalls: summary.toolCalls.filter(call => call.tool === 'write').length, editCalls: summary.toolCalls.filter(call => call.tool === 'edit').length, leftover: fsLeftover },
  }))

  const hookResult = evaluateHookChain(observations)
  const hookReasons = []
  if (hookResult.missing.length > 0) hookReasons.push('missing or unbalanced waterfall/hook events: ' + hookResult.missing.join(', '))
  if (hookResult.violations.length > 0) hookReasons.push('listeners registered after the tail sentinel: ' + [...new Set(hookResult.violations.map(item => item.event))].join(', '))
  if (hookResult.trackingUnavailable) hookReasons.push('Cordis event listener introspection was unavailable, so tail coverage cannot be proven')
  checks.push(check('L3.hook-chain', 'L3', hookResult.pass, {
    code: 'hook-chain-broken',
    message: hookResult.pass ? undefined : hookReasons.join('; ') + ' (a listener may have swallowed next())',
    evidence: {
      seen: Object.keys(hookResult.counts).sort(),
      missing: hookResult.missing,
      unbalanced: hookResult.unbalanced,
      violations: hookResult.violations,
      trackingUnavailable: hookResult.trackingUnavailable,
      counts: hookResult.counts,
      entryCounts: hookResult.entryCounts,
    },
  }))

  const lifecycleResult = evaluateHookChain(observations, REQUIRED_LIFECYCLE_HOOKS)
  checks.push(check('L3.lifecycle', 'L3', lifecycleResult.pass, {
    code: 'lifecycle-event-missing',
    message: lifecycleResult.pass ? undefined : 'missing lifecycle events: ' + lifecycleResult.missing.join(', '),
    evidence: { required: REQUIRED_LIFECYCLE_HOOKS, missing: lifecycleResult.missing },
  }))

  const changes = run.workspaceChanges ?? []
  const declared = Array.isArray(allowedWorkspaceChanges) ? allowedWorkspaceChanges.filter(item => typeof item === 'string' && item.length > 0) : []
  const unexpectedChanges = changes.filter(change =>
    !isAllowedWorkspaceChange(change, changes, [GENERIC_PROBE_FILE, ...declared]),
  )
  const probeFileCreated = changes.some(change => change.path === GENERIC_PROBE_FILE && change.kind === 'added')
  const workspaceOk = unexpectedChanges.length === 0 && probeFileCreated
  let workspaceCode
  if (unexpectedChanges.length > 0) workspaceCode = 'unexpected-workspace-change'
  else if (!probeFileCreated) workspaceCode = 'probe-marker-missing'
  checks.push(check('L3.workspace', 'L3', workspaceOk, {
    code: workspaceCode,
    message: workspaceOk ? undefined : (unexpectedChanges.length > 0 ? 'unexpected workspace changes: ' + unexpectedChanges.map(c => c.kind + ' ' + c.path).join(', ') : 'probe marker file was not created in the temporary workspace'),
    evidence: { changes, expectedAllowed: [GENERIC_PROBE_FILE, ...declared] },
  }))

  const runtimeErrorPattern = /(?:UnhandledPromiseRejection|uncaughtException|uncaught exception|fatal error)/i
  const runtimeError = runtimeErrorPattern.test(run.stderr ?? '') || (observations?.errors?.length ?? 0) > 0
  checks.push(check('L3.runtime-errors', 'L3', !runtimeError, {
    code: 'unhandled-rejection',
    message: runtimeError ? 'runtime diagnostics reported errors: ' + ((observations?.errors ?? []).join('; ') || 'stderr contained a fatal/unhandled error') : undefined,
    evidence: { stderrBytes: (run.stderr ?? '').length, probeErrors: observations?.errors ?? [] },
  }))
  return checks
}

export function evaluateScenario({ scenario, run, observations, mockState }) {
  const checks = []
  const idPrefix = 'L4.scenario.' + scenario.name
  const expect = scenario.expect
  const summary = summarizeRunEvents(run.events)
  const exitOk = run.exitCode === expect.exitCode && !run.timedOut
  checks.push(check(idPrefix + '.exit', 'L4', exitOk, {
    code: run.timedOut ? 'loop-timeout' : 'scenario-assertion-failed',
    message: exitOk ? undefined : 'expected exit code ' + expect.exitCode + ', got ' + String(run.exitCode) + (run.timedOut ? ' (timed out)' : ''),
    evidence: { exitCode: run.exitCode, timedOut: run.timedOut, durationMs: run.durationMs },
  }))

  if (expect.exitCode === 0) {
    const finalOk = summary.finalEvent?.reason?.kind === 'completed'
    checks.push(check(idPrefix + '.final', 'L4', finalOk, { code: 'scenario-assertion-failed', message: finalOk ? undefined : 'turn did not finish with a completed final event' }))
    if (expect.finalTextContains !== undefined) {
      const text = typeof summary.finalEvent?.text === 'string' ? summary.finalEvent.text : ''
      const ok = text.includes(expect.finalTextContains)
      checks.push(check(idPrefix + '.final-text', 'L4', ok, { code: 'scenario-assertion-failed', message: ok ? undefined : 'final text does not contain the expected substring' }))
    }
  }

  const firstMain = mockState?.mainRequests?.[0]
  if (expect.toolsAvailable.length > 0) {
    const tools = Array.isArray(firstMain?.tools) ? firstMain.tools : []
    const missing = expect.toolsAvailable.filter(tool => !tools.includes(tool))
    checks.push(check(idPrefix + '.tools-available', 'L4', missing.length === 0, {
      code: 'scenario-tool-missing',
      message: missing.length === 0 ? undefined : 'expected tools were not offered to the model: ' + missing.join(', '),
      evidence: { missing, availableCount: tools.length },
    }))
  }

  if (expect.systemPromptContains.length > 0) {
    const systems = (mockState?.mainRequests ?? []).map(request => String(request.systemText ?? ''))
    const missing = expect.systemPromptContains.filter(fragment => !systems.some(text => text.includes(fragment)))
    checks.push(check(idPrefix + '.system-prompt', 'L4', missing.length === 0, {
      code: 'scenario-assertion-failed',
      message: missing.length === 0 ? undefined : 'system prompt did not contain: ' + missing.join(' | '),
      evidence: { missingCount: missing.length },
    }))
  }

  if (expect.toolCalls.length > 0) {
    const mismatches = []
    for (const expected of expect.toolCalls) {
      const calls = summary.toolCalls.filter(call => call.tool === expected.name && (expected.input === undefined || deepSubset(expected.input, call.input)))
      const matched = calls.find(call => {
        const result = summary.toolResults.find(item => item.callId === call.callId)
        if (result === undefined) return false
        return expected.status === 'ok' ? result.status === 'completed' : result.status === 'error'
      })
      if (matched === undefined) mismatches.push(expected.name + ' (' + expected.status + ')')
    }
    checks.push(check(idPrefix + '.tool-calls', 'L4', mismatches.length === 0, {
      code: 'scenario-assertion-failed',
      message: mismatches.length === 0 ? undefined : 'expected tool calls did not succeed with the requested status: ' + mismatches.join(', '),
      evidence: { mismatches, calls: summary.toolCalls.map(call => call.tool), results: summary.toolResults.map(result => result.status) },
    }))
  }

  if (expect.toolResultContains !== undefined) {
    const ok = summary.toolResults.some(result => typeof result.result === 'string' && result.result.includes(expect.toolResultContains))
    checks.push(check(idPrefix + '.tool-result', 'L4', ok, { code: 'scenario-assertion-failed', message: ok ? undefined : 'no tool result contained the expected substring' }))
  }

  const changes = run.workspaceChanges ?? []
  const unexpected = changes.filter(change => !isAllowedWorkspaceChange(change, changes, expect.workspaceChanges))
  checks.push(check(idPrefix + '.workspace', 'L4', unexpected.length === 0, {
    code: 'unexpected-workspace-change',
    message: unexpected.length === 0 ? undefined : 'workspace changes were not declared in expect.workspaceChanges: ' + unexpected.map(c => c.kind + ' ' + c.path).join(', '),
    evidence: { changes, declared: expect.workspaceChanges },
  }))

  const missingTools = mockState?.missingTools ?? []
  const unexpectedRequests = mockState?.unexpectedRequests ?? []
  const mockOk = missingTools.length === 0 && unexpectedRequests.length === 0
  checks.push(check(idPrefix + '.mock-script', 'L4', mockOk, {
    code: 'scenario-assertion-failed',
    message: mockOk ? undefined : 'mock LLM script could not be followed (missing tools or unexpected extra main requests)',
    evidence: { missingTools, unexpectedRequests, mainRequests: mockState?.mainRequests?.length ?? 0 },
  }))

  // Only require hooks the scenario's scripted turns can actually reach.
  const hasToolStep = scenario.llm.some(step => step.kind === 'tool') || summary.toolCalls.length > 0
  const scriptedTools = new Set(scenario.llm.filter(step => step.kind === 'tool').map(step => step.tool))
  const requiredHooks = [
    ...MODEL_HOOKS,
    ...(hasToolStep ? TOOL_HOOKS : []),
    ...(scriptedTools.has('write') || scriptedTools.has('edit') ? FS_HOOKS : []),
  ]
  const hookResult = evaluateHookChain(observations, requiredHooks)
  const scenarioHookReasons = []
  if (hookResult.missing.length > 0) scenarioHookReasons.push('missing or unbalanced hook events: ' + hookResult.missing.join(', '))
  if (hookResult.violations.length > 0) scenarioHookReasons.push('listeners registered after the tail sentinel: ' + [...new Set(hookResult.violations.map(item => item.event))].join(', '))
  if (hookResult.trackingUnavailable) scenarioHookReasons.push('Cordis event listener introspection was unavailable')
  checks.push(check(idPrefix + '.hook-chain', 'L4', hookResult.pass, {
    code: 'hook-chain-broken',
    message: hookResult.pass ? undefined : 'hook coverage incomplete in scenario run: ' + scenarioHookReasons.join('; '),
    evidence: {
      missing: hookResult.missing,
      unbalanced: hookResult.unbalanced,
      violations: hookResult.violations,
      trackingUnavailable: hookResult.trackingUnavailable,
      counts: hookResult.counts,
      entryCounts: hookResult.entryCounts,
      required: requiredHooks,
    },
  }))
  return checks
}

export function evaluateUninstall({ run, observations, targetName }) {
  const checks = []
  const summary = summarizeRunEvents(run.events)
  const exited = run.exitCode === 0 && !run.timedOut && summary.finalEvent?.reason?.kind === 'completed'
  checks.push(check('L5.profile-boots-without-plugin', 'L5', exited, { code: 'uninstall-failed', message: exited ? undefined : 'profile did not complete a headless run after removing the target plugin' }))
  const entries = targetEntries(observations, targetName)
  checks.push(check('L5.target-entry-absent', 'L5', entries.length === 0, { code: 'uninstall-failed', message: entries.length === 0 ? undefined : 'target loader entries remain after uninstall: ' + entries.map(e => e.id ?? e.name).join(', '), evidence: { entries } }))
  return checks
}

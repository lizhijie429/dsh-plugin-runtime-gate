/**
 * Probe plugin installed into the temporary verification profile.
 * It records loader state, agent/tool/fs waterfall delivery and lifecycle events,
 * and registers the harmless `gate_probe` tool used by the default mock-LLM loop.
 * Every waterfall passes through next(); emit/serial observers return nothing.
 */
import fs from 'node:fs'
import path from 'node:path'

export const name = 'runtime-gate-probe'
export const inject = ['tools']

const OBS_PATH = process.env.DSH_RUNTIME_GATE_OBS
const PROBE_FILE = 'gate-probe-runtime-gate.txt'
const GENERIC_FS_PROBE_FILE = 'gate-fs-probe.txt'
const MAX_HOOK_ORDER = 500
// Best-effort ordering window: let short-delay target registrations land before
// the probe appends its normal tail sentinels. Correctness does NOT rely on
// this delay: at dispatch time the probe verifies the tail is still the last
// active listener through Cordis's EventsService._hooks registry and records a
// violation (and re-hangs the tail) if a listener was appended after it.
const PROBE_ACTIVATION_SETTLE_MS = 500
const MAX_CHAIN_VIOLATIONS = 100

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

export async function apply(ctx) {
  const data = {
    schemaVersion: 1,
    probeVersion: 4,
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    hooks: {},
    hookEntries: {},
    chainTracking: null,
    chainViolations: [],
    hookOrder: [],
    toolResults: [],
    probeCalls: [],
    loader: [],
    errors: [],
  }

  function readLoader() {
    try {
      const loader = typeof ctx?.get === 'function' ? ctx.get('loader') : undefined
      if (loader === undefined || typeof loader.entries !== 'function') return undefined
      return [...loader.entries()]
    } catch {
      return undefined
    }
  }

  function serviceAvailable(service, fiber) {
    // Query the entry's own inject-aware context. Do not reach through ctx.root:
    // Cordis forbids reading root without an explicit inject declaration. Shutdown
    // snapshots are rejected by persist() instead of being persisted as fact.
    try {
      return fiber?.ctx !== undefined && typeof fiber.ctx.get === 'function' && fiber.ctx.get(service) !== undefined
    } catch {
      return false
    }
  }

  function snapshotLoader() {
    const entries = readLoader()
    if (entries === undefined) {
      data.loaderError = 'loader service unavailable'
      return []
    }
    return entries.map(entry => {
      const row = {
        id: entry?.options?.id ?? null,
        name: entry?.options?.name ?? null,
        disabled: entry?.disabled === true,
        state: typeof entry?.fiber?.state === 'number' ? entry.fiber.state : null,
        missingServices: [],
      }
      try {
        const fiber = entry?.fiber
        if (fiber !== undefined && fiber.inject !== undefined) {
          row.missingServices = Object.keys(fiber.inject ?? {}).filter(service => !serviceAvailable(service, fiber))
        }
      } catch {
        /* diagnostics only */
      }
      return row
    })
  }

  function persist() {
    if (typeof OBS_PATH !== 'string' || OBS_PATH === '') return
    try {
      const snapshot = snapshotLoader()
      // Fiber state 5 is UNLOADING. Only replace the recorded composition with a
      // live snapshot that still has active entries and no unloading fibers; this
      // keeps shutdown teardown from turning real services into false missing ones.
      const hasActive = snapshot.some(row => row.state === 2)
      const hasUnloading = snapshot.some(row => row.state === 5)
      const stable = snapshot.length > 0 && hasActive && !hasUnloading
      if (stable || data.loader.length === 0) data.loader = snapshot
      fs.writeFileSync(OBS_PATH, JSON.stringify(data), 'utf8')
    } catch (error) {
      data.errors.push('persist: ' + errorText(error))
    }
  }

  function record(event) {
    data.hooks[event] = (data.hooks[event] ?? 0) + 1
    if (data.hookOrder.length < MAX_HOOK_ORDER) data.hookOrder.push(event)
    persist()
  }

  function recordEntry(event) {
    data.hookEntries[event] = (data.hookEntries[event] ?? 0) + 1
    if (data.hookOrder.length < MAX_HOOK_ORDER) data.hookOrder.push(event + '#entry')
    persist()
  }

  function on(event, listener, options) {
    try {
      if (options === undefined) ctx.on(event, listener)
      else ctx.on(event, listener, options)
      return true
    } catch (error) {
      data.errors.push('listen ' + event + ': ' + errorText(error))
      persist()
      return false
    }
  }

  const tailHooks = new Map()

  function eventsService() {
    try {
      const direct = ctx?.events
      if (direct !== undefined) return direct
    } catch { /* fall through to ctx.get */ }
    try {
      return typeof ctx?.get === 'function' ? ctx.get('events') : undefined
    } catch {
      return undefined
    }
  }

  function eventHooks(event) {
    const hooks = eventsService()?._hooks?.[event]
    return Array.isArray(hooks) ? hooks : undefined
  }

  function recordChainViolation(event, phase, after, rehung) {
    if (data.chainViolations.length >= MAX_CHAIN_VIOLATIONS) return
    data.chainViolations.push({ event, phase, after, rehung })
    persist()
  }

  /**
   * Deterministic tail-coverage check. Cordis snapshots the listener array at
   * dispatch start and appends normal listeners after existing ones. If a
   * target/companion appends a listener after our tail (timer, session/created
   * callback, etc.), move the tail back to the live end for future dispatches
   * and record a violation that makes L3.hook-chain fail.
   */
  function ensureTail(event, phase) {
    const tail = tailHooks.get(event)
    if (tail === undefined) return
    const hooks = eventHooks(event)
    if (hooks === undefined) {
      if (data.chainTracking !== false) {
        data.chainTracking = false
        data.errors.push('chain-introspection-unavailable: ' + event)
        persist()
      }
      return
    }
    data.chainTracking = true
    const index = hooks.indexOf(tail)
    if (index === -1) {
      recordChainViolation(event, phase, 0, false)
      return
    }
    const after = hooks.slice(index + 1).filter(hook => hook !== undefined && hook.removed !== true)
    if (after.length === 0) return
    hooks.splice(index, 1)
    hooks.push(tail)
    recordChainViolation(event, phase, after.length, true)
  }

  function checkAllTails(phase) {
    for (const event of tailHooks.keys()) ensureTail(event, phase)
  }

  function waterfall(event) {
    // Entry sentinel: always first, records that dispatch reached this hook.
    // It must use EventOptions (DSH 0.4 removed the boolean shorthand).
    const entryOk = on(event, (...args) => {
      ensureTail(event, 'dispatch')
      recordEntry(event)
      return args[args.length - 1]()
    }, { prepend: true })
    // Tail sentinel: appended after existing listeners. A target listener that
    // returns without calling next() prevents this observer from being reached.
    const tailOk = on(event, (...args) => {
      record(event)
      ensureTail(event, 'tail')
      return args[args.length - 1]()
    })
    const hooks = eventHooks(event)
    const tail = hooks?.[hooks.length - 1]
    if (entryOk && tailOk && tail !== undefined) {
      tailHooks.set(event, tail)
      data.chainTracking = true
    } else {
      data.chainTracking = false
      data.errors.push('chain-sentinel-install-failed: ' + event)
      persist()
    }
  }

  function lifecycle(event) {
    on(event, () => {
      record(event)
      checkAllTails('lifecycle:' + event)
    })
  }

  await new Promise(resolve => setTimeout(resolve, PROBE_ACTIVATION_SETTLE_MS))

  /* ---- agent, prompt and LLM waterfalls ---- */
  waterfall('system-prompt/assemble')
  waterfall('agent/pre-step')
  // Deprecated in DSH 0.4 but still dispatched and part of the declared gate.
  waterfall('agent/request')
  waterfall('llm/stream')

  /* ---- tool waterfalls and result observer ---- */
  waterfall('tools/pre-execute')
  waterfall('tools/execute')
  waterfall('tools/post-execute')
  on('tools/result', (exec, result) => {
    record('tools/result')
    data.toolResults.push({
      name: typeof exec?.name === 'string' ? exec.name : null,
      callId: exec?.callId === undefined ? null : String(exec.callId),
      isError: result?.isError === true,
    })
    checkAllTails('tools/result')
    persist()
  })

  /* ---- filesystem and working-directory waterfalls ---- */
  waterfall('fs/write-intent')
  waterfall('fs/edit-intent')
  waterfall('working-directory/access')

  /* ---- stable lifecycle observers (no next()) ---- */
  lifecycle('session/created')
  lifecycle('session/event')
  lifecycle('session/flush')
  lifecycle('session/disposed')
  lifecycle('agent/created')
  lifecycle('agent/status')
  lifecycle('agent/inbox/inserted')
  lifecycle('agent/inbox/claimed')
  lifecycle('agent/assistant-stream')
  lifecycle('agent/turn-stopping')
  lifecycle('agent/disposed')

  try {
    ctx.tools.register({
      name: 'gate_probe',
      description: 'Runtime Gate probe tool. Writes a small marker file into the session workspace and returns ok.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          marker: { type: 'string', description: 'Short alphanumeric marker used in the marker filename.' },
        },
      },
      timeoutMs: 15000,
      isConcurrencySafe: () => true,
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { ok: { type: 'boolean' }, text: { type: 'string' } },
          required: ['ok', 'text'],
        },
        render(_args, value) {
          return [{ type: 'text', text: value?.text ?? '' }]
        },
      },
      async execute(args, exec) {
        const marker = typeof args?.marker === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(args.marker) ? args.marker : 'runtime-gate'
        const filename = 'gate-probe-' + marker + '.txt'
        try {
          fs.writeFileSync(path.join(process.cwd(), filename), 'runtime-gate-probe\n', 'utf8')
          // Remove the harness-owned filesystem probe file after the built-in write/edit calls.
          fs.rmSync(path.join(process.cwd(), GENERIC_FS_PROBE_FILE), { force: true })
        } catch (error) {
          data.errors.push('probe write: ' + errorText(error))
          persist()
          throw error
        }
        data.probeCalls.push({ marker, filename, callId: exec?.callId === undefined ? null : String(exec.callId) })
        persist()
        return { ok: true, text: 'gate probe ok' }
      },
    })
  } catch (error) {
    data.errors.push('register: ' + errorText(error))
  }

  if (data.chainTracking !== true) {
    data.chainTracking = false
    if (!data.errors.some(message => message.includes('chain-introspection-unavailable') || message.includes('chain-sentinel-install-failed'))) {
      data.errors.push('chain-tracking-unavailable')
    }
  }
  persist()
}

export { PROBE_FILE, GENERIC_FS_PROBE_FILE, OBS_PATH }

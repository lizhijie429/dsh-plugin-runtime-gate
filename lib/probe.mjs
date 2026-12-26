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

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

export function apply(ctx) {
  const data = {
    schemaVersion: 1,
    probeVersion: 2,
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    hooks: {},
    hookOrder: [],
    toolResults: [],
    probeCalls: [],
    loader: [],
    errors: [],
  }

  function readLoader() {
    try {
      const loader = ctx?.loader ?? (typeof ctx.get === 'function' ? ctx.get('loader') : undefined)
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

  function on(event, listener) {
    try {
      ctx.on(event, listener)
    } catch (error) {
      data.errors.push('listen ' + event + ': ' + errorText(error))
      persist()
    }
  }

  /* ---- agent, prompt and LLM waterfalls ---- */
  on('system-prompt/assemble', async (_assembly, _context, next) => {
    record('system-prompt/assemble')
    return next()
  })
  on('agent/pre-step', async (_payload, next) => {
    record('agent/pre-step')
    return next()
  })
  on('agent/request', async (_payload, next) => {
    record('agent/request')
    return next()
  })
  on('agent/request-error', async (_payload, next) => {
    record('agent/request-error')
    return next()
  })
  on('llm/stream', (_options, next) => {
    record('llm/stream')
    return next()
  })
  on('compaction/summary-error', (_payload, next) => {
    record('compaction/summary-error')
    return next()
  })

  /* ---- tool waterfalls and result observer ---- */
  on('tools/pre-execute', async (_exec, next) => {
    record('tools/pre-execute')
    return next()
  })
  on('tools/execute', async (_exec, next) => {
    record('tools/execute')
    return next()
  })
  on('tools/post-execute', async (_exec, _result, next) => {
    record('tools/post-execute')
    return next()
  })
  on('tools/result', (exec, result) => {
    record('tools/result')
    data.toolResults.push({
      name: typeof exec?.name === 'string' ? exec.name : null,
      callId: exec?.callId === undefined ? null : String(exec.callId),
      isError: result?.isError === true,
    })
    persist()
  })

  /* ---- filesystem and approval waterfalls ---- */
  on('fs/write-intent', async (_target, _actor, next) => {
    record('fs/write-intent')
    return next()
  })
  on('fs/edit-intent', async (_target, _actor, next) => {
    record('fs/edit-intent')
    return next()
  })
  on('fs/delete-intent', async (_target, _actor, next) => {
    record('fs/delete-intent')
    return next()
  })
  on('approval/request', async (_request, next) => {
    record('approval/request')
    return next()
  })
  on('user-questions/request', async (_request, next) => {
    record('user-questions/request')
    return next()
  })
  on('working-directory/access', async (_request, next) => {
    record('working-directory/access')
    return next()
  })
  on('workspace/session-activity', async (_request, next) => {
    record('workspace/session-activity')
    return next()
  })

  /* ---- lifecycle observers (no next()) ---- */
  on('session/created', () => { record('session/created') })
  on('session/event', () => { record('session/event') })
  on('session/flush', () => { record('session/flush') })
  on('session/disposed', () => { record('session/disposed') })
  on('agent/created', () => { record('agent/created') })
  on('agent/status', () => { record('agent/status') })
  on('agent/inbox/inserted', () => { record('agent/inbox/inserted') })
  on('agent/inbox/claimed', () => { record('agent/inbox/claimed') })
  on('agent/inbox/discarded', () => { record('agent/inbox/discarded') })
  on('agent/assistant-stream', () => { record('agent/assistant-stream') })
  on('agent/turn-stopping', async () => { record('agent/turn-stopping') })
  on('agent/error', () => { record('agent/error') })
  on('agent/disposed', () => { record('agent/disposed') })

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

  persist()
}

export { PROBE_FILE, GENERIC_FS_PROBE_FILE, OBS_PATH }

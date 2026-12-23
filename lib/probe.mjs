/**
 * Probe plugin installed into the temporary verification profile.
 * It records loader state and core hook delivery, and registers the harmless
 * `gate_probe` tool used by the default mock-LLM loop. Every waterfall passes
 * through next(); the probe must never change DSH behavior by itself.
 */
import fs from 'node:fs'
import path from 'node:path'

export const name = 'runtime-gate-probe'
export const inject = ['tools']

const OBS_PATH = process.env.DSH_RUNTIME_GATE_OBS
const PROBE_FILE = 'gate-probe-runtime-gate.txt'

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

export function apply(ctx) {
  const data = {
    schemaVersion: 1,
    probeVersion: 1,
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
      const loader = typeof ctx.get === 'function' ? ctx.get('loader') : undefined
      if (loader === undefined || typeof loader.entries !== 'function') return undefined
      return [...loader.entries()]
    } catch {
      return undefined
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
        if (fiber !== undefined && fiber.ctx !== undefined && typeof fiber.ctx.get === 'function') {
          row.missingServices = Object.keys(fiber.inject ?? {}).filter(service => fiber.ctx.get(service) === undefined)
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
      data.loader = snapshotLoader()
      fs.writeFileSync(OBS_PATH, JSON.stringify(data), 'utf8')
    } catch (error) {
      data.errors.push('persist: ' + errorText(error))
    }
  }

  function record(event) {
    data.hooks[event] = (data.hooks[event] ?? 0) + 1
    data.hookOrder.push(event)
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

  on('system-prompt/assemble', async (_assembly, _context, next) => {
    record('system-prompt/assemble')
    return next()
  })
  on('agent/pre-step', async (_payload, next) => {
    record('agent/pre-step')
    return next()
  })
  on('llm/stream', (_options, next) => {
    record('llm/stream')
    return next()
  })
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


export { PROBE_FILE, OBS_PATH }

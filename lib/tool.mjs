/** Optional read-only runtime_gate tool: status/list only; never runs plugin code. */
import { sanitizeText } from './process.mjs'

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: { type: 'string', enum: ['status', 'list'], description: 'status = summary; list = per-plugin rows.' },
  },
  required: ['action'],
}

const OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: { ok: { type: 'boolean' }, text: { type: 'string' } },
  required: ['ok', 'text'],
}

export function createRuntimeGateTool({ controller }) {
  return {
    name: 'runtime_gate',
    description: 'Read the local Runtime Gate verification board: which installed third-party DSH plugins have runtime evidence for the current DSH version. Read-only; does not run plugin code.',
    parameters: PARAMETERS,
    timeoutMs: 15000,
    isConcurrencySafe: () => true,
    output: { schema: OUTPUT, render(_args, value) { return [{ type: 'text', text: value?.text ?? '' }] } },
    async execute(args) {
      const action = String(args?.action ?? 'status')
      if (action !== 'status' && action !== 'list') {
        return { ok: false, text: 'runtime_gate: action must be status or list' }
      }
      try {
        const status = await controller.getStatus()
        const rows = status.plugins ?? []
        if (action === 'list') {
          const lines = rows.length === 0 ? ['No installed third-party plugins found.'] : rows.map(row => row.name + '@' + (row.version ?? '?') + ' [' + row.status + ']' + (row.reasons?.length ? ' (' + row.reasons.join(', ') + ')' : ''))
          return { ok: true, text: sanitizeText(lines.join('\n'), 6000) }
        }
        const summary = status.summary ?? {}
        const text = 'DSH ' + (status.currentDshVersion ?? 'unknown') + ': ' + rows.length + ' installed third-party plugin(s); verified=' + (summary.verified ?? 0) + ' bootOnly=' + (summary.bootOnly ?? 0) + ' stale=' + (summary.stale ?? 0) + ' aged=' + (summary.aged ?? 0) + ' failed=' + (summary.failed ?? 0) + ' inconclusive=' + (summary.inconclusive ?? 0) + ' unverified=' + (summary.unverified ?? 0)
        return { ok: true, text }
      } catch (error) {
        return { ok: false, text: 'runtime_gate failed: ' + sanitizeText(error instanceof Error ? error.message : String(error), 300) }
      }
    },
  }
}

export function registerRuntimeGateTool(ctx, controller, log = () => {}) {
  if (typeof ctx?.inject !== 'function') return
  try {
    ctx.inject(['tools'], sub => {
      try {
        sub.effect(() => sub.tools.register(createRuntimeGateTool({ controller })), 'runtime-gate: read-only tool')
      } catch (error) {
        log('tool.register-failed ' + (error instanceof Error ? error.message : String(error)))
      }
    })
  } catch {
    /* tools is optional */
  }
}


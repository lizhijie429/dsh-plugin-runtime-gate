export const name = 'gate-companion'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register({
    name: 'companion_ping',
    description: 'Return a small pong from the companion plugin.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    timeoutMs: 5000,
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' }, text: { type: 'string' } }, required: ['ok', 'text'] },
      render(_args, value) { return [{ type: 'text', text: value?.text ?? '' }] },
    },
    async execute() { return { ok: true, text: 'companion pong' } },
  })
}

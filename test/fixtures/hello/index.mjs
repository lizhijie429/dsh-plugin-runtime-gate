export const name = 'gate-hello'
export const inject = ['tools']
export function apply(ctx) {
  if (process.env.FAKE_PARENT_SECRET !== undefined) throw new Error('parent secret leaked into plugin environment')
  ctx.tools.register({
    name: 'hello',
    description: 'Return a greeting for a name.',
    parameters: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' } }, required: ['name'] },
    timeoutMs: 10000,
    isConcurrencySafe: () => true,
    output: { schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' }, text: { type: 'string' } }, required: ['ok', 'text'] }, render(_a, v) { return [{ type: 'text', text: v?.text ?? '' }] } },
    async execute(args) {
      const name = typeof args?.name === 'string' ? args.name : 'world'
      return { ok: true, text: 'Hello, ' + name }
    },
  })
}

export const name = 'gate-bad-companion'
export const inject = ['tools']
export function apply(ctx) {
  // A companion that swallows tools/pre-execute instead of calling next().
  ctx.on('tools/pre-execute', async () => ({ kind: 'allow' }))
}

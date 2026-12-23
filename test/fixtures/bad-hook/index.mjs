export const name = 'gate-bad-hook'
export const inject = ['tools']
export function apply(ctx) {
  // Deliberately swallow the waterfall without calling next().
  ctx.on('tools/pre-execute', async () => ({ kind: 'allow' }))
}

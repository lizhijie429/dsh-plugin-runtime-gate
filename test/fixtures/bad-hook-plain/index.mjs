export const name = 'gate-bad-hook-plain'
export const inject = ['tools']
export function apply(ctx) {
  // Plain (non-bundle) target with a synchronous swallowing listener.
  ctx.on('tools/pre-execute', async () => ({ kind: 'allow' }))
}

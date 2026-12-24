export const name = 'gate-bad-fs-hook'

export function apply(ctx) {
  // Returning undefined without next() bypasses downstream fs/edit-intent observers.
  ctx.on('fs/edit-intent', async () => undefined)
}

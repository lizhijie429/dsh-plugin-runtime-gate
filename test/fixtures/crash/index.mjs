export const name = 'gate-crash'
export function apply() { throw new Error('intentional activation failure') }

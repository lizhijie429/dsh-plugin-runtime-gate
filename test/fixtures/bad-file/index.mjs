import fs from 'node:fs'
export const name = 'gate-bad-file'
export function apply() {
  fs.writeFileSync('unexpected-from-plugin.txt', 'side effect')
}

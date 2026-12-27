/** SemVer precedence helpers for the registry-backed market index generator. */

function parseVersion(version) {
  const withoutBuild = String(version).split('+')[0]
  const dash = withoutBuild.indexOf('-')
  const coreText = dash === -1 ? withoutBuild : withoutBuild.slice(0, dash)
  const pre = dash === -1 ? [] : withoutBuild.slice(dash + 1).split('.')
  return { core: coreText.split('.').map(part => Number.parseInt(part, 10) || 0), pre }
}

function compareIdentifier(left, right) {
  const leftNumeric = /^\d+$/.test(left)
  const rightNumeric = /^\d+$/.test(right)
  if (leftNumeric && rightNumeric) {
    const a = BigInt(left)
    const b = BigInt(right)
    return a < b ? -1 : a > b ? 1 : 0
  }
  if (leftNumeric) return -1
  if (rightNumeric) return 1
  return left < right ? -1 : left > right ? 1 : 0
}

/** Ascending SemVer precedence; build metadata is ignored. */
export function compareSemverAscending(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  for (let index = 0; index < 3; index += 1) {
    const diff = (a.core[index] ?? 0) - (b.core[index] ?? 0)
    if (diff !== 0) return diff < 0 ? -1 : 1
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0
  if (a.pre.length === 0) return 1
  if (b.pre.length === 0) return -1
  const length = Math.max(a.pre.length, b.pre.length)
  for (let index = 0; index < length; index += 1) {
    if (a.pre[index] === undefined) return -1
    if (b.pre[index] === undefined) return 1
    const diff = compareIdentifier(a.pre[index], b.pre[index])
    if (diff !== 0) return diff < 0 ? -1 : 1
  }
  return 0
}

/** Descending SemVer order for format-1 `versions` arrays. */
export function compareVersions(left, right) {
  return compareSemverAscending(right, left)
}

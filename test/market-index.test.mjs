import test from 'node:test'
import assert from 'node:assert/strict'
import { compareSemverAscending, compareVersions } from '../scripts/semver-compare.mjs'

test('market index: SemVer prerelease precedence sorts rc.10 above rc.2', () => {
  assert.equal(compareSemverAscending('0.2.0-rc.2', '0.2.0-rc.10'), -1)
  assert.equal(compareSemverAscending('0.2.0-rc.10', '0.2.0-rc.2'), 1)
  assert.equal(compareVersions('0.2.0-rc.10', '0.2.0-rc.2'), -1, 'descending order puts rc.10 first')
  assert.equal(compareVersions('0.2.0-rc.2', '0.2.0-rc.10'), 1)
  assert.equal(compareVersions('0.2.0', '0.2.0-rc.10'), -1)
  assert.equal(compareVersions('0.2.0+build.9', '0.2.0+build.1'), 0, 'build metadata is ignored')
  assert.equal(compareVersions('0.2.1', '0.2.0'), -1)
  const sorted = ['0.2.0-rc.2', '0.2.0-rc.10', '0.2.0', '0.1.9', '0.2.0-rc.1'].sort(compareVersions)
  assert.deepEqual(sorted, ['0.2.0', '0.2.0-rc.10', '0.2.0-rc.2', '0.2.0-rc.1', '0.1.9'])
})

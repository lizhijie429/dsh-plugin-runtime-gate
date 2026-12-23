import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createTarGz, filesDigest, readPackageJsonFromTarGz, readTarGz, stripPackagePrefix, tarballIntegrity } from '../lib/tar.mjs'

test('tar: round-trips UTF-8 paths, binary files and deterministic archives', () => {
  const entries = [
    { path: 'package/package.json', data: JSON.stringify({ name: 'demo', version: '1.2.3' }) },
    { path: 'package/中文目录/说明.txt', data: '你好，运行时门禁\n' },
    { path: 'package/lib/binary.bin', data: Buffer.from([0, 1, 2, 255, 254, 10]) },
  ]
  const a = createTarGz(entries)
  const b = createTarGz(entries)
  assert.deepEqual(a, b, 'same entries must produce byte-identical gzip output')
  const read = readTarGz(a)
  assert.equal(read.length, 3)
  assert.equal(read[1].path, 'package/中文目录/说明.txt')
  assert.equal(read[1].data.toString('utf8'), '你好，运行时门禁\n')
  assert.deepEqual([...read[2].data], [0, 1, 2, 255, 254, 10])
  assert.equal(read[0].size, entries[0].data.length)
})

test('tar: filesDigest is order-independent, path-bound and content-bound', () => {
  const one = { path: 'package/a.txt', data: 'one' }
  const two = { path: 'package/b.txt', data: 'two' }
  const d1 = filesDigest([one, two])
  const d2 = filesDigest([two, one])
  assert.equal(d1, d2)
  assert.match(d1, /^sha256:[0-9a-f]{64}$/)
  assert.notEqual(d1, filesDigest([one, { path: 'package/b.txt', data: 'changed' }]))
  assert.notEqual(d1, filesDigest([one, { path: 'package/c.txt', data: 'two' }]))
  assert.equal(d1, filesDigest([{ path: './package/a.txt', data: Buffer.from('one') }, { path: 'b.txt', data: 'two' }]))
})

test('tar: integrity uses SRI sha512 and package.json is read from package/ prefix', () => {
  const buffer = createTarGz([{ path: 'package/package.json', data: '\uFEFF{"name":"demo","version":"9.9.9"}' }])
  const integrity = tarballIntegrity(buffer)
  assert.equal(integrity, 'sha512-' + createHash('sha512').update(buffer).digest('base64'))
  assert.deepEqual(readPackageJsonFromTarGz(buffer), { name: 'demo', version: '9.9.9' })
  assert.equal(stripPackagePrefix('package/lib/x.mjs'), 'lib/x.mjs')
  assert.throws(() => readPackageJsonFromTarGz(createTarGz([{ path: 'package/index.mjs', data: 'x' }])), /package.json/)
})

test('tar: rejects entries with empty paths', () => {
  assert.throws(() => createTarGz([{ path: '', data: 'x' }]), /path is required/)
})


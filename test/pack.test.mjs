import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PackError, manifestKind, packInstalledDirectory, packPlugin, readDirectoryManifest, shortDigest } from '../lib/pack.mjs'
import { verifyPlugin } from '../lib/verify.mjs'
import { readPackageJsonFromTarGz, readTarGz, stripPackagePrefix } from '../lib/tar.mjs'

test('pack: packInstalledDirectory packs only package files, deterministically and without node_modules/.git', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-pack-'))
  try {
    const dir = path.join(root, 'installed')
    fs.mkdirSync(path.join(dir, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'node_modules', 'dep'), { recursive: true })
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@scope/demo', version: '2.0.0', type: 'module', main: 'index.mjs', dsh: { client: { platform: 'web' } } }))
    fs.writeFileSync(path.join(dir, 'index.mjs'), 'export const name = "demo"\n')
    fs.writeFileSync(path.join(dir, 'lib', 'extra.js'), 'export const x = 1\n')
    fs.writeFileSync(path.join(dir, 'node_modules', 'dep', 'index.js'), 'ignored')
    fs.writeFileSync(path.join(dir, '.git', 'config'), 'ignored')
    const first = packInstalledDirectory(dir)
    const second = packInstalledDirectory(dir)
    assert.equal(first.sourceType, 'installed-dir')
    assert.equal(first.packedBy, 'direct')
    assert.equal(first.fileCount, 3)
    assert.equal(first.tarballSha512, second.tarballSha512)
    assert.equal(first.filesSha256, second.filesSha256)
    const files = readTarGz(first.tarballBuffer).map(entry => stripPackagePrefix(entry.path)).sort()
    assert.deepEqual(files, ['index.mjs', 'lib/extra.js', 'package.json'])
    assert.deepEqual(readPackageJsonFromTarGz(first.tarballBuffer), { name: '@scope/demo', version: '2.0.0', type: 'module', main: 'index.mjs', dsh: { client: { platform: 'web' } } })
    assert.deepEqual(first.manifestKind, ['client'])
    assert.deepEqual(manifestKind({ dsh: { bundle: {}, client: {} } }), ['bundle', 'client'])
    assert.deepEqual(manifestKind({}), ['plain'])
    assert.match(shortDigest(first.filesSha256), /^[0-9a-f]{16}…$/)
    assert.match(shortDigest(first.tarballSha512), /^[A-Za-z0-9+/=]{1,16}…$/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('pack: accepts a prebuilt tarball and rejects missing/invalid inputs with PackError', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-pack-input-'))
  try {
    const dir = path.join(root, 'plugin')
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo-plugin', version: '1.0.0' }))
    fs.writeFileSync(path.join(dir, 'index.mjs'), 'export function apply() {}')
    const built = packInstalledDirectory(dir)
    const tgz = path.join(root, 'demo-plugin-1.0.0.tgz')
    fs.writeFileSync(tgz, built.tarballBuffer)
    const packed = await packPlugin(tgz, { tempDir: path.join(root, 'unused') })
    assert.equal(packed.sourceType, 'tarball')
    assert.equal(packed.packedBy, 'provided')
    assert.equal(packed.manifest.name, 'demo-plugin')
    assert.equal(packed.fileCount, 2)
    assert.equal(packed.tarballSha512, built.tarballSha512)
    await assert.rejects(() => packPlugin(path.join(root, 'missing'), { tempDir: root }), error => error instanceof PackError && error.code === 'pack-failed')
    const badDir = path.join(root, 'bad')
    fs.mkdirSync(badDir)
    fs.writeFileSync(path.join(badDir, 'package.json'), '{not json')
    await assert.rejects(() => packPlugin(badDir, { tempDir: root }), error => error instanceof PackError && error.code === 'pack-failed')
    assert.throws(() => readDirectoryManifest(badDir), PackError)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})


test('receipt: pack-failure diagnostics never leak absolute paths', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-receipt-path-'))
  try {
    const badDir = path.join(root, 'bad-plugin')
    fs.mkdirSync(badDir)
    fs.writeFileSync(path.join(badDir, 'README.md'), 'missing package.json')
    const tempParent = path.join(root, 'temp')
    fs.mkdirSync(tempParent)
    const result = await verifyPlugin({
      input: badDir,
      runtime: { kind: 'node', command: process.execPath, argsPrefix: [], version: '0.3.0-rc.5', packageDir: 'stub', source: 'stub' },
      tempParent,
      timeoutMs: 5000,
    })
    assert.equal(result.receipt.verdict, 'fail')
    const serialized = JSON.stringify(result.receipt)
    assert.ok(!serialized.includes(root), 'the receipt must not contain the absolute temp/input path')
    assert.ok(!/[A-Za-z]:[\\/]/.test(serialized), 'the receipt must not contain drive-rooted paths')
    assert.ok(!/\/(?:tmp|home|Users|root|var|private|mnt|workspace|opt)\//.test(serialized), 'the receipt must not contain POSIX absolute paths')
    assert.match(result.receipt.checks.find(item => item.id === 'L0.pack').message, /<path>/)
    assert.deepEqual(fs.readdirSync(tempParent), [], 'temporary verification directory must be cleaned')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

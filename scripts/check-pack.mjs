/**
 * Release sanity check: actually run `npm pack` into a temp directory and inspect
 * the tarball that would be published (whitelist, required files, BOM-free text).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { packPlugin } from '../lib/pack.mjs'
import { readTarGz, stripPackagePrefix } from '../lib/tar.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const REQUIRED_PACKED = [
  'package.json', 'index.mjs', 'cordis.patch.yml', 'LICENSE', 'README.md', 'README.en.md', 'CHANGELOG.md',
  'bin/dsh-plugin-runtime-gate.mjs',
  'lib/cli.mjs', 'lib/client.js', 'lib/verify.mjs', 'lib/probe.mjs', 'lib/probe-package.mjs', 'lib/settings-api.mjs',
  'lib/schema.mjs', 'lib/host-status.mjs', 'lib/tool.mjs', 'lib/assertions.mjs', 'lib/mock-llm.mjs', 'lib/pack.mjs', 'lib/composition.mjs',
  'lib/receipt.mjs', 'lib/registry.mjs', 'lib/report.mjs', 'lib/matrix.mjs', 'lib/runtime.mjs', 'lib/scenario.mjs',
  'lib/tar.mjs', 'lib/env.mjs', 'lib/process.mjs', 'lib/version.mjs', 'lib/config.mjs',
  'vendor/README.md', 'vendor/cosmokit/index.mjs', 'vendor/schemastery/index.mjs',
  'locale/zh.json', 'locale/en.json', 'assets/icon.svg',
  'schema/receipt.v1.schema.json', 'schema/matrix.v1.schema.json', 'schema/scenario.v1.schema.json',
  'examples/dsh-plugin-runtime-gate.config.json', 'examples/README.md', 'examples/advisory-review.yml',
]
const FORBIDDEN_PREFIXES = ['test/', 'scripts/', 'docs/', '.github/', 'tmp/', 'node_modules/', '.git/']
const TEXT_EXTENSIONS = new Set(['.js', '.mjs', '.json', '.md', '.yml', '.yaml', '.svg', '.txt'])

function fail(message) { throw new Error(message) }

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-pack-check-'))
try {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  if (manifest.name !== 'dsh-plugin-runtime-gate') fail('unexpected package name: ' + manifest.name)
  if (!manifest.bin || manifest.bin['dsh-plugin-runtime-gate'] !== './bin/dsh-plugin-runtime-gate.mjs') fail('bin mapping is wrong')
  if (manifest.engines?.dsh !== '^0.3.0-rc.4 || ^0.4.0-rc.1') fail('engines.dsh baseline changed without review')
  if (manifest.engines?.node !== '^24.22.3 || >=26.13.1') fail('engines.node must match the supported DSH 0.4 runtime range')
  if (manifest.dsh?.manifestVersion !== 1 || manifest.dsh?.bundle?.patch !== './cordis.patch.yml') fail('dsh.bundle.patch declaration is wrong')
  if (manifest.dsh?.client?.platform !== 'web') fail('dsh.client.platform must be web')
  const packed = await packPlugin(ROOT, { tempDir, env: process.env, ignoreScripts: true })
  if (packed.manifest.name !== manifest.name || packed.manifest.version !== manifest.version) fail('packed manifest differs from source')
  const entries = readTarGz(packed.tarballBuffer)
  const files = entries.map(entry => stripPackagePrefix(entry.path)).filter(name => name !== '').sort()
  for (const required of REQUIRED_PACKED) if (!files.includes(required)) fail('missing packed file: ' + required)
  for (const file of files) {
    for (const prefix of FORBIDDEN_PREFIXES) if (file.startsWith(prefix)) fail('forbidden file was packed: ' + file)
  }
  for (const entry of entries) {
    const relative = stripPackagePrefix(entry.path)
    if (!TEXT_EXTENSIONS.has(path.extname(relative).toLowerCase())) continue
    const data = entry.data
    if (data.length >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) fail('packed file has a UTF-8 BOM: ' + relative)
  }
  console.log('check-pack: OK - ' + files.length + ' files, ' + packed.filesSha256 + ', ' + packed.tarballSha512.slice(0, 24) + '...')
} catch (error) {
  console.error('check-pack: FAIL - ' + (error instanceof Error ? error.message : String(error)))
  process.exitCode = 1
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

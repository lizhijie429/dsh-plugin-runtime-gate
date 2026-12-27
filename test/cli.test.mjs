import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { packageVersion } from '../lib/version.mjs'
import { UsageError, helpText, parseArgs, runCli } from '../lib/cli.mjs'
import { finalizeReceipt } from '../lib/receipt.mjs'

function memoryIo() {
  const out = []; const err = []
  return {
    stdout: { write(chunk) { out.push(String(chunk)) } },
    stderr: { write(chunk) { err.push(String(chunk)) } },
    out: () => out.join(''), err: () => err.join(''),
  }
}

test('cli: parses repeatable options, equals syntax and rejects bad flags', () => {
  const parsed = parseArgs(['matrix', 'plugin-dir', '--dsh', 'one', '--dsh=two', '--json', '--merge', 'a', '--merge=b', '--full'])
  assert.equal(parsed.command, 'matrix')
  assert.deepEqual(parsed.positionals, ['plugin-dir'])
  assert.deepEqual(parsed.options.dsh, ['one', 'two'])
  assert.deepEqual(parsed.options.merge, ['a', 'b'])
  assert.equal(parsed.options.json, true)
  assert.equal(parsed.options.full, true)
  assert.throws(() => parseArgs(['verify', '--unknown']), UsageError)
  assert.throws(() => parseArgs(['verify', '--dsh']), UsageError)
  assert.throws(() => parseArgs(['verify', '--json=1']), UsageError)
  assert.throws(() => parseArgs(['verify', '--advisory=1']), UsageError)
  assert.equal(parseArgs(['verify', '--advisory']).options.advisory, true)
})

test('cli: help/version and usage error exit codes', async () => {
  const io = memoryIo()
  assert.equal(await runCli(['--version'], { ...io }), 0)
  assert.equal(io.out().trim(), packageVersion())
  const io2 = memoryIo()
  assert.equal(await runCli(['--help'], { ...io2 }), 0)
  assert.match(io2.out(), /verify \[plugin\]/)
  assert.match(helpText(), /Exit codes: 0 pass, 1 verification failed, 2 usage\/runtime\/setup error, 3 inconclusive/)
  const io3 = memoryIo()
  assert.equal(await runCli(['matrix'], { ...io3 }), 2)
  assert.match(io3.err(), /matrix needs a plugin path or at least one --merge/)
  const io4 = memoryIo()
  assert.equal(await runCli(['verify', '--timeout', '0'], { ...io4 }), 2)
  assert.match(io4.err(), /--timeout must be an integer/)
})

test('cli: runtime resolution errors exit 2 and --json emits an error object', async () => {
  const io = memoryIo()
  const missing = 'C:\\definitely-missing-runtime-gate-dsh-path'
  const code = await runCli(['runtime', '--dsh', missing, '--json'], { ...io, cwd: process.cwd(), env: process.env })
  assert.equal(code, 2)
  const advisoryIo = memoryIo()
  assert.equal(await runCli(['runtime', '--dsh', missing, '--json', '--advisory'], { ...advisoryIo, cwd: process.cwd(), env: process.env }), 2)
  const payload = JSON.parse(io.out())
  assert.equal(payload.ok, false)
  assert.equal(payload.error.code, 'runtime-unavailable')
  assert.match(io.err(), /runtime-unavailable/)
})

test('cli: runtime command accepts an explicit DSH 0.4.0-rc.1 package', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-cli-runtime04-'))
  try {
    const pkg = path.join(root, 'dsh-0.4')
    fs.mkdirSync(path.join(pkg, 'lib'), { recursive: true })
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.4.0-rc.1' }))
    fs.writeFileSync(path.join(pkg, 'lib', 'bin.js'), "process.stdout.write('0.4.0-rc.1\\n')\n")
    const io = memoryIo()
    const code = await runCli(['runtime', '--dsh', pkg, '--json'], { ...io, cwd: root, env: process.env })
    assert.equal(code, 0, io.err())
    const payload = JSON.parse(io.out())
    assert.equal(payload.version, '0.4.0-rc.1')
    assert.equal(payload.supported, true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('cli: parses exemption, upgrade, companion and artifact expectation options', () => {
  const parsed = parseArgs(['verify', 'plugin.tgz', '--allow-version', '--from', 'old.tgz', '--with', 'one.tgz', '--with=two.tgz', '--expect-tarball-sha512', 'sha512-abc', '--expect-files-sha256', 'sha256:def', '--expect-git-head', '0123456789abcdef'])
  assert.equal(parsed.options['allow-version'], true)
  assert.deepEqual(parsed.options.from, ['old.tgz'])
  assert.deepEqual(parsed.options.with, ['one.tgz', 'two.tgz'])
  assert.deepEqual(parsed.options['expect-tarball-sha512'], ['sha512-abc'])
  assert.deepEqual(parsed.options['expect-files-sha256'], ['sha256:def'])
  assert.deepEqual(parsed.options['expect-git-head'], ['0123456789abcdef'])
  assert.throws(() => parseArgs(['verify', '--allow-version=1']), UsageError)
  const help = helpText()
  for (const flag of ['--allow-version', '--from <path>', '--with <path>', '--expect-tarball-sha512', '--expect-files-sha256', '--expect-git-head', '--advisory']) assert.ok(help.includes(flag), 'help missing ' + flag)
})

test('cli: parses install environment options and validates values', async () => {
  const parsed = parseArgs([
    'verify', 'plugin.tgz', '--host-services', 'web', '--strict-dep-builds', 'false',
    '--allow-build', 'pkg-a', '--allow-build=pkg-b', '--ignore-build', 'pkg-c',
    '--pnpm-store', 'store-dir', '--prefer-offline', '--offline', '--install-timeout', '600',
  ])
  assert.equal(parsed.options['host-services'][0], 'web')
  assert.equal(parsed.options['strict-dep-builds'][0], 'false')
  assert.deepEqual(parsed.options['allow-build'], ['pkg-a', 'pkg-b'])
  assert.deepEqual(parsed.options['ignore-build'], ['pkg-c'])
  assert.deepEqual(parsed.options['pnpm-store'], ['store-dir'])
  assert.equal(parsed.options['prefer-offline'], true)
  assert.equal(parsed.options.offline, true)
  assert.deepEqual(parsed.options['install-timeout'], ['600'])
  const help = helpText()
  for (const flag of ['--host-services <none|web>', '--strict-dep-builds <true|false>', '--allow-build <pkg>', '--ignore-build <pkg>', '--pnpm-store <dir>', '--prefer-offline', '--offline', '--install-timeout <seconds>']) {
    assert.ok(help.includes(flag), 'help missing ' + flag)
  }
  const badHost = memoryIo()
  assert.equal(await runCli(['verify', '--host-services', 'desktop'], { ...badHost }), 2)
  assert.match(badHost.err(), /--host-services must be none or web/)
  const badStrict = memoryIo()
  assert.equal(await runCli(['verify', '--strict-dep-builds', 'maybe'], { ...badStrict }), 2)
  assert.match(badStrict.err(), /--strict-dep-builds must be true or false/)
  const badTimeout = memoryIo()
  assert.equal(await runCli(['verify', '--install-timeout', '0'], { ...badTimeout }), 2)
  assert.match(badTimeout.err(), /--install-timeout must be an integer/)
})

function writeFakeDsh(packageDir, version) {
  fs.mkdirSync(path.join(packageDir, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version }))
  fs.writeFileSync(path.join(packageDir, 'lib', 'bin.js'), 'process.stdout.write(' + JSON.stringify(version + '\n') + ')\n')
}

function writeValidPlugin(pluginDir) {
  fs.mkdirSync(pluginDir, { recursive: true })
  fs.writeFileSync(path.join(pluginDir, 'package.json'), JSON.stringify({ name: 'advisory-fixture', version: '1.0.0', main: 'index.js' }))
  fs.writeFileSync(path.join(pluginDir, 'index.js'), 'export default function apply() {}\n')
}

test('cli: --advisory exits 0 for produced verification fail/inconclusive results while preserving verdicts', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-cli-advisory-'))
  try {
    const runtimePkg = path.join(root, 'fake-dsh')
    writeFakeDsh(runtimePkg, '0.3.0-rc.5')
    const pluginDir = path.join(root, 'plugin')
    writeValidPlugin(pluginDir)
    const env = { ...process.env }
    const wrongDigest = 'sha256:' + '0'.repeat(64)
    const outDir = path.join(root, 'out')
    const io = memoryIo()
    const code = await runCli(['verify', pluginDir, '--dsh', runtimePkg, '--expect-files-sha256', wrongDigest, '--json', '--advisory', '--out', outDir, '--timeout', '30'], { ...io, cwd: root, env })
    assert.equal(code, 0, io.err())
    const receipt = JSON.parse(io.out())
    assert.equal(receipt.verdict, 'fail')
    assert.equal(receipt.checks.find(item => item.id === 'L0.expectations').status, 'fail')
    assert.equal(receipt.checks.some(item => item.id === 'L0.pack'), false)
    assert.ok(fs.existsSync(path.join(outDir, 'receipt.json')))

    const strictIo = memoryIo()
    const strictCode = await runCli(['verify', pluginDir, '--dsh', runtimePkg, '--expect-files-sha256', wrongDigest, '--json', '--timeout', '30'], { ...strictIo, cwd: root, env })
    assert.equal(strictCode, 1)

    const matrixIo = memoryIo()
    const matrixCode = await runCli(['matrix', '--merge', outDir, '--json', '--advisory'], { ...matrixIo, cwd: root, env })
    assert.equal(matrixCode, 0, matrixIo.err())
    const matrix = JSON.parse(matrixIo.out())
    assert.equal(matrix.subjects[0].cells[0].verdict, 'fail')

    const strictMatrixIo = memoryIo()
    assert.equal(await runCli(['matrix', '--merge', outDir, '--json'], { ...strictMatrixIo, cwd: root, env }), 1)

    const inconclusive = structuredClone(receipt)
    inconclusive.verdict = 'inconclusive'
    inconclusive.highestLevel = 'L0'
    inconclusive.checks = [{ id: 'L0.manifest', level: 'L0', status: 'inconclusive' }]
    delete inconclusive.receiptDigest
    const inconclusiveDir = path.join(root, 'inconclusive')
    fs.mkdirSync(inconclusiveDir)
    fs.writeFileSync(path.join(inconclusiveDir, 'receipt.json'), JSON.stringify(finalizeReceipt(inconclusive)))
    const incAdvisoryIo = memoryIo()
    assert.equal(await runCli(['matrix', '--merge', inconclusiveDir, '--json', '--advisory'], { ...incAdvisoryIo, cwd: root, env }), 0)
    assert.equal(JSON.parse(incAdvisoryIo.out()).subjects[0].cells[0].verdict, 'inconclusive')
    const incStrictIo = memoryIo()
    assert.equal(await runCli(['matrix', '--merge', inconclusiveDir, '--json'], { ...incStrictIo, cwd: root, env }), 3)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('cli: --advisory never suppresses packaging setup failures', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-cli-advisory-pack-'))
  try {
    const runtimePkg = path.join(root, 'fake-dsh')
    writeFakeDsh(runtimePkg, '0.3.0-rc.5')
    const badPlugin = path.join(root, 'bad-plugin')
    fs.mkdirSync(badPlugin)
    const outDir = path.join(root, 'out')
    const env = { ...process.env }

    const io = memoryIo()
    const code = await runCli(['verify', badPlugin, '--dsh', runtimePkg, '--json', '--advisory', '--out', outDir, '--timeout', '30'], { ...io, cwd: root, env })
    assert.equal(code, 2, io.err())
    const receipt = JSON.parse(io.out())
    assert.equal(receipt.verdict, 'fail')
    assert.equal(receipt.checks.find(item => item.id === 'L0.pack').status, 'fail')
    assert.ok(fs.existsSync(path.join(outDir, 'receipt.json')))
    assert.match(io.err(), /advisory mode: packaging\/setup failure, exiting 2/)

    const strictIo = memoryIo()
    const strictCode = await runCli(['verify', badPlugin, '--dsh', runtimePkg, '--json', '--timeout', '30'], { ...strictIo, cwd: root, env })
    assert.equal(strictCode, 1)

    const matrixIo = memoryIo()
    const matrixCode = await runCli(['matrix', '--merge', outDir, '--json', '--advisory'], { ...matrixIo, cwd: root, env })
    assert.equal(matrixCode, 2, matrixIo.err())
    assert.equal(JSON.parse(matrixIo.out()).subjects[0].cells[0].verdict, 'fail')

    const strictMatrixIo = memoryIo()
    assert.equal(await runCli(['matrix', '--merge', outDir, '--json'], { ...strictMatrixIo, cwd: root, env }), 1)

    for (const [label, check] of [['upgrade', { id: 'L1.upgrade-from', level: 'L1', status: 'fail', code: 'upgrade-from-pack-failed' }], ['companion', { id: 'L1.companions', level: 'L1', status: 'fail', code: 'companion-pack-failed' }]]) {
      const setupReceipt = structuredClone(receipt)
      setupReceipt.highestLevel = 'L1'
      setupReceipt.checks = [check]
      delete setupReceipt.receiptDigest
      const setupDir = path.join(root, 'setup-' + label)
      fs.mkdirSync(setupDir)
      fs.writeFileSync(path.join(setupDir, 'receipt.json'), JSON.stringify(finalizeReceipt(setupReceipt)))
      const advIo = memoryIo()
      assert.equal(await runCli(['matrix', '--merge', setupDir, '--json', '--advisory'], { ...advIo, cwd: root, env }), 2)
      assert.match(advIo.err(), /advisory mode: packaging\/setup failure/)
      const strictIo = memoryIo()
      assert.equal(await runCli(['matrix', '--merge', setupDir, '--json'], { ...strictIo, cwd: root, env }), 1)
    }

    const missingRuntimeIo = memoryIo()
    assert.equal(await runCli(['verify', badPlugin, '--dsh', path.join(root, 'missing-runtime'), '--json', '--advisory'], { ...missingRuntimeIo, cwd: root, env }), 2)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('cli: matrix --merge requires existing paths and at least one valid receipt', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-cli-merge-'))
  try {
    const missing = path.join(root, 'does-not-exist')
    const empty = path.join(root, 'empty')
    const invalid = path.join(root, 'invalid')
    fs.mkdirSync(empty)
    fs.mkdirSync(invalid)
    fs.writeFileSync(path.join(invalid, 'receipt.json'), JSON.stringify({ schemaVersion: 1, kind: 'dsh-plugin-runtime-gate/receipt', verdict: 'pass' }))
    const env = { ...process.env }

    for (const args of [
      ['matrix', '--merge', missing, '--json'],
      ['matrix', '--merge', missing, '--json', '--advisory'],
    ]) {
      const io = memoryIo()
      assert.equal(await runCli(args, { ...io, cwd: root, env }), 2)
      assert.match(io.err(), /--merge path does not exist/)
    }
    for (const args of [
      ['matrix', '--merge', empty, '--json'],
      ['matrix', '--merge', empty, '--json', '--advisory'],
      ['matrix', '--merge', invalid, '--json'],
      ['matrix', '--merge', invalid, '--json', '--advisory'],
    ]) {
      const io = memoryIo()
      assert.equal(await runCli(args, { ...io, cwd: root, env }), 2)
      assert.match(io.err(), /matrix has no valid receipts/)
    }
    const invalidIo = memoryIo()
    assert.equal(await runCli(['matrix', '--merge', invalid, '--json'], { ...invalidIo, cwd: root, env }), 2)
    assert.match(invalidIo.err(), /invalid or tampered receipt/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

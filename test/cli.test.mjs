import test from 'node:test'
import assert from 'node:assert/strict'
import { packageVersion } from '../lib/version.mjs'
import { UsageError, helpText, parseArgs, runCli } from '../lib/cli.mjs'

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
  const payload = JSON.parse(io.out())
  assert.equal(payload.ok, false)
  assert.equal(payload.error.code, 'runtime-unavailable')
  assert.match(io.err(), /runtime-unavailable/)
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
  for (const flag of ['--allow-version', '--from <path>', '--with <path>', '--expect-tarball-sha512', '--expect-files-sha256', '--expect-git-head']) assert.ok(help.includes(flag), 'help missing ' + flag)
})

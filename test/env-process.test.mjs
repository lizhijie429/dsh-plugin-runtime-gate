import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCleanEnv, envGet, prependPath } from '../lib/env.mjs'
import { findExecutableOnPath, runProcess, sanitizeDiagnostic, sanitizeText } from '../lib/process.mjs'

test('env: allowlist keeps system/PATH, strips secrets and CI-injected variables, adds mock overrides', () => {
  const source = {
    Path: 'C:\\Windows;C:\\Tools',
    SystemRoot: 'C:\\Windows',
    USERPROFILE: 'C:\\Users\\demo',
    DEEPSEEK_API_KEY: 'sk-real-secret',
    GITHUB_TOKEN: 'ghp_1234567890abcdef',
    ACTIONS_RUNTIME_TOKEN: 'runner-token',
    GITHUB_ACTIONS: 'true',
    CI: 'true',
    FAKE_PARENT_SECRET: 'do-not-leak',
    DSH_RUNTIME_PATH: 'D:\\dsh',
    NPM_CONFIG_REGISTRY: 'https://registry.example',
  }
  const { env, dropped } = buildCleanEnv(source, { extra: { DSH_HOME: 'C:\\tmp\\home', DEEPSEEK_API_KEY: 'mock' } })
  assert.equal(env.DSH_HOME, 'C:\\tmp\\home')
  assert.equal(env.DEEPSEEK_API_KEY, 'mock')
  assert.equal(env.DSH_TELEMETRY_DISABLED, '1')
  assert.equal(env.NO_COLOR, '1')
  assert.equal(env.FORCE_COLOR, '0')
  assert.equal(env.SystemRoot, 'C:\\Windows')
  assert.equal(env.DSH_RUNTIME_PATH, 'D:\\dsh')
  assert.equal(env.FAKE_PARENT_SECRET, undefined)
  assert.equal(env.GITHUB_TOKEN, undefined)
  assert.equal(env.ACTIONS_RUNTIME_TOKEN, undefined)
  assert.equal(env.CI, undefined)
  for (const name of ['DEEPSEEK_API_KEY', 'GITHUB_TOKEN', 'ACTIONS_RUNTIME_TOKEN', 'GITHUB_ACTIONS', 'CI', 'FAKE_PARENT_SECRET']) assert.ok(dropped.includes(name), name + ' should be reported dropped')
})

test('env: prependPath avoids duplicates and envGet is case-insensitive', () => {
  const env = { Path: 'C:\\Windows' }
  prependPath(env, ['D:\\tools', 'D:\\tools', 'C:\\Windows'])
  assert.equal(env.Path.split(';')[0], 'D:\\tools')
  assert.equal(env.Path.split(';').filter(part => part === 'D:\\tools').length, 1)
  assert.equal(envGet({ Path: 'x' }, 'PATH'), 'x')
})

test('process: captures stdout/stderr and exit code without a shell', async () => {
  const result = await runProcess(process.execPath, ['-e', 'process.stdout.write("out"); process.stderr.write("err"); process.exit(3)'], { timeoutMs: 10000 })
  assert.equal(result.ok, false)
  assert.equal(result.code, 3)
  assert.equal(result.stdout, 'out')
  assert.equal(result.stderr, 'err')
  assert.equal(result.timedOut, false)
})

test('process: timeout kills a child tree and reports timedOut', async () => {
  const started = Date.now()
  const result = await runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { timeoutMs: 250, killAfterMs: 500 })
  assert.equal(result.timedOut, true)
  assert.equal(result.ok, false)
  assert.ok(Date.now() - started < 10000)
})

test('process: output is bounded with tail truncation', async () => {
  const result = await runProcess(process.execPath, ['-e', 'process.stdout.write("a".repeat(2000) + "TAIL")'], { timeoutMs: 10000, maxOutputBytes: 64 })
  assert.equal(result.ok, true)
  assert.equal(result.truncated, true)
  assert.ok(result.stdout.endsWith('TAIL'))
  assert.ok(Buffer.byteLength(result.stdout) <= 64)
})

test('process: findExecutableOnPath finds node and diagnostics redact tokens', () => {
  const found = findExecutableOnPath(['node'], process.env)
  assert.ok(typeof found === 'string' && found.length > 0)
  const sanitized = sanitizeDiagnostic('token sk-abcdefghijklmnop leaked\nline2')
  assert.ok(!sanitized.includes('sk-abcdefghijklmnop'))
  assert.ok(sanitized.includes('[redacted]'))
  assert.equal(sanitizeText('a\nb\u0000c', 100), 'a b c')
})


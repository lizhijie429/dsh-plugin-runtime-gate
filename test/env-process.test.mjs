import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCleanEnv, envGet, normalizeWindowsEnv, prependPath } from '../lib/env.mjs'
import { findExecutableOnPath, redactDiagnosticPaths, runProcess, sanitizeDiagnostic, sanitizeText } from '../lib/process.mjs'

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
  const delimiter = process.platform === 'win32' ? ';' : ':'
  const root = process.platform === 'win32' ? 'C:\\Windows' : '/usr'
  const tools = process.platform === 'win32' ? 'D:\\tools' : '/opt/tools'
  const env = { Path: root }
  prependPath(env, [tools, tools, root])
  assert.equal(env.Path.split(delimiter)[0], tools)
  assert.equal(env.Path.split(delimiter).filter(part => part === tools).length, 1)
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
  const windowsSample = ['C:', 'Users', 'alice', 'secret', 'package.json'].join(String.fromCharCode(92))
  const posixSample = ['', 'home', 'alice', 'repo', 'file.txt'].join('/')
  assert.equal(redactDiagnosticPaths('cannot read ' + windowsSample), 'cannot read <path>')
  assert.equal(redactDiagnosticPaths('open ' + posixSample + ' failed'), 'open <path> failed')
  assert.equal(redactDiagnosticPaths('see https://example.com/a/b'), 'see https://example.com/a/b')
})


test('env: normalizes Windows root variables so unexpanded ProgramData cannot create cwd-relative CLR caches', () => {
  const literal = { Path: 'C:\\Windows', SystemRoot: 'C:\\Windows', SystemDrive: '%SystemDrive%', ProgramData: '%SystemDrive%\\ProgramData' }
  normalizeWindowsEnv(literal)
  assert.equal(literal.SystemRoot, 'C:\\Windows')
  assert.equal(literal.windir, 'C:\\Windows')
  assert.equal(literal.SystemDrive, 'C:')
  assert.equal(literal.ProgramData, 'C:\\ProgramData')
  assert.equal(literal.ComSpec, 'C:\\Windows\\System32\\cmd.exe')
  assert.equal(literal.PATHEXT, '.COM;.EXE;.BAT;.CMD')

  const stripped = { Path: 'C:\\Windows' }
  normalizeWindowsEnv(stripped)
  assert.equal(stripped.SystemRoot, 'C:\\Windows')
  assert.equal(stripped.SystemDrive, 'C:')
  assert.equal(stripped.ProgramData, 'C:\\ProgramData')

  const alternateDrive = { windir: 'D:\\WinNT', ProgramData: '%SystemDrive%\\ProgramData' }
  normalizeWindowsEnv(alternateDrive)
  assert.equal(alternateDrive.SystemRoot, 'D:\\WinNT')
  assert.equal(alternateDrive.SystemDrive, 'D:')
  assert.equal(alternateDrive.ProgramData, 'D:\\ProgramData')
  assert.equal(alternateDrive.ComSpec, 'D:\\WinNT\\System32\\cmd.exe')

  const userPaths = { SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\demo', TEMP: '%USERPROFILE%\\AppData\\Local\\Temp', APPDATA: '%UNKNOWN_VAR%\\AppData' }
  normalizeWindowsEnv(userPaths)
  assert.equal(userPaths.TEMP, 'C:\\Users\\demo\\AppData\\Local\\Temp')
  assert.equal(userPaths.APPDATA, undefined, 'unresolvable cache variables are dropped rather than passed literally')

  if (process.platform === 'win32') {
    const { env } = buildCleanEnv({ Path: 'C:\\Windows', SystemRoot: 'C:\\Windows', ProgramData: '%SystemDrive%\\ProgramData', DEEPSEEK_API_KEY: 'sk-real-secret' })
    assert.equal(envGet(env, 'SystemDrive'), 'C:')
    assert.equal(envGet(env, 'ProgramData'), 'C:\\ProgramData')
    assert.equal(envGet(env, 'ComSpec'), 'C:\\Windows\\System32\\cmd.exe')
    assert.equal(envGet(env, 'DEEPSEEK_API_KEY'), undefined)
    for (const key of ['SystemRoot', 'windir', 'SystemDrive', 'ProgramData', 'ComSpec']) assert.equal(/%[A-Za-z_]+%/.test(envGet(env, key) ?? ''), false, key + ' must not stay unexpanded')
  }
})

test('process: redaction handles spaces, parentheses, arbitrary POSIX roots and concrete roots', () => {
  const samples = [
    ['failed in C:\\Users\\Alice Smith\\My Project\\secret.txt', []],
    ['failed at /tmp/project(alpha)/private/file.txt', []],
    ['failed at /tmp/my project/private/file.txt', []],
    ['TMPDIR=/data/tmp/project/secret.txt', []],
    ['open /var/tmp/alice/repo/file.txt failed', []],
  ]
  for (const [sample] of samples) {
    const out = redactDiagnosticPaths(sample)
    assert.ok(out.includes('<path>'), sample)
    for (const leaked of ['Alice', 'My Project', 'project(alpha)', 'my project', '/data/tmp', 'secret.txt']) {
      assert.equal(out.includes(leaked), false, sample + ' leaked ' + leaked + ' as ' + out)
    }
  }
  assert.equal(redactDiagnosticPaths('open /var/tmp/alice/repo/file.txt failed'), 'open <path> failed')
  assert.equal(redactDiagnosticPaths('see https://example.com/a/b'), 'see https://example.com/a/b')
  assert.equal(redactDiagnosticPaths('failed at C:\\Users\\Alice Smith\\secret.txt', ['C:\\Users\\Alice Smith']), 'failed at <path>')
})

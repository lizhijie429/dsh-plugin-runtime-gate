import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SUPPORTED_DSH_RANGE, compareSemver, describeRuntime, describeRuntimePath, isSupportedDshVersion, parseSemver, parseVersionFromText, resolveRuntime, satisfiesSemverRange } from '../lib/runtime.mjs'

function writeFakeDsh(packageDir, version) {
  fs.mkdirSync(path.join(packageDir, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version }))
  fs.writeFileSync(path.join(packageDir, 'lib', 'bin.js'), 'process.stdout.write(' + JSON.stringify(version + '\n') + ')\n')
}

test('runtime: semver parsing and declared ^0.3.0-rc.4 || ^0.4.0-rc.1 baseline', () => {
  assert.deepEqual(parseSemver('0.3.0-rc.5'), { major: 0, minor: 3, patch: 0, pre: ['rc', 5] })
  assert.equal(parseSemver('not-a-version'), undefined)
  assert.ok(compareSemver('0.3.0', '0.3.0-rc.5') > 0)
  assert.ok(compareSemver('0.3.0-rc.5', '0.3.0-rc.4') > 0)
  assert.ok(compareSemver('0.3.0-rc.3', '0.3.0-rc.5') < 0)
  assert.equal(parseVersionFromText('dsh 0.3.0-rc.5\n'), '0.3.0-rc.5')
  assert.equal(parseVersionFromText('prefix 0.3.1 text'), '0.3.1')
  assert.equal(SUPPORTED_DSH_RANGE, '^0.3.0-rc.4 || ^0.4.0-rc.1')
  for (const version of ['0.3.0-rc.4', '0.3.0-rc.5', '0.3.0', '0.3.1-alpha.0', '0.3.9', '0.4.0-rc.1', '0.4.0-rc.2', '0.4.0', '0.4.1-alpha.0', '0.4.9']) assert.equal(isSupportedDshVersion(version), true, version)
  for (const version of ['0.2.2-rc.5', '0.3.0-rc.3', '0.3.0-beta.9', '0.3.0-0', '0.4.0-alpha.1', '0.4.0-rc.0', '0.5.0-alpha.0', '0.5.0', '1.0.0', 'garbage', '']) assert.equal(isSupportedDshVersion(version), false, version)
  assert.equal(satisfiesSemverRange('0.4.0-rc.1', '>=0.3.0-rc.4 <0.5.0-0'), true)
  assert.equal(satisfiesSemverRange('0.5.0', '>=0.3.0-rc.4 <0.5.0-0'), false)
})

test('runtime: resolves npm package dir, package.json and bin.js paths', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-runtime-'))
  try {
    const pkg = path.join(root, 'dsh-pkg')
    writeFakeDsh(pkg, '0.3.0-rc.5')
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }
    const byDir = await resolveRuntime({ dsh: pkg, cwd: root, env })
    assert.equal(byDir.kind, 'node')
    assert.equal(byDir.version, '0.3.0-rc.5')
    assert.equal(byDir.argsPrefix[0], path.join(pkg, 'lib', 'bin.js'))
    const byJson = await resolveRuntime({ dsh: path.join(pkg, 'package.json'), cwd: root, env })
    assert.equal(byJson.version, '0.3.0-rc.5')
    const byBin = await resolveRuntime({ dsh: path.join(pkg, 'lib', 'bin.js'), cwd: root, env })
    assert.equal(byBin.kind, 'node')
    const description = describeRuntime(byDir)
    assert.equal(description.supported, true)
    assert.equal(description.version, '0.3.0-rc.5')
    writeFakeDsh(pkg, '0.4.0-rc.1')
    const dsh04 = await resolveRuntime({ dsh: pkg, cwd: root, env })
    assert.equal(dsh04.version, '0.4.0-rc.1')
    assert.equal(describeRuntime(dsh04).supported, true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('runtime: rejects unsupported explicit runtime and accepts version matching from project candidates', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-runtime-project-'))
  try {
    const project = path.join(root, 'project')
    const pkg = path.join(project, 'node_modules', '@deepseek-ai', 'dsh')
    writeFakeDsh(pkg, '0.3.0-rc.5')
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }
    const matched = await resolveRuntime({ dsh: '0.3.0-rc.5', cwd: project, pluginDir: project, env })
    assert.equal(matched.version, '0.3.0-rc.5')
    writeFakeDsh(pkg, '0.3.0-rc.4')
    const rc4 = await resolveRuntime({ dsh: pkg, cwd: project, env })
    assert.equal(rc4.version, '0.3.0-rc.4')
    writeFakeDsh(pkg, '0.4.0-rc.1')
    const rc04 = await resolveRuntime({ dsh: '0.4.0-rc.1', cwd: project, pluginDir: project, env })
    assert.equal(rc04.version, '0.4.0-rc.1')
    writeFakeDsh(pkg, '0.2.2-rc.5')
    await assert.rejects(() => resolveRuntime({ dsh: pkg, cwd: project, env }), error => error.code === 'runtime-unsupported')
    await assert.rejects(() => resolveRuntime({ dsh: '0.2.2-rc.5', cwd: project, pluginDir: project, env }), error => error.code === 'runtime-unsupported')
    await assert.rejects(() => resolveRuntime({ dsh: '9.9.9', cwd: project, pluginDir: project, env }), error => error.code === 'runtime-unavailable')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('runtime: separates missing candidates from candidates whose --version probe fails', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-runtime-broken-'))
  try {
    const project = path.join(root, 'project')
    const pkg = path.join(project, 'node_modules', '@deepseek-ai', 'dsh')
    writeFakeDsh(pkg, '0.4.0-rc.1')
    fs.writeFileSync(path.join(pkg, 'lib', 'bin.js'), 'process.exit(3)\n')
    const env = { PATH: '', SystemRoot: process.env.SystemRoot }
    await assert.rejects(
      () => resolveRuntime({ dsh: pkg, cwd: project, env }),
      error => error.code === 'runtime-probe-failed',
    )
    await assert.rejects(
      () => resolveRuntime({ cwd: project, pluginDir: project, env }),
      error => error.code === 'runtime-probe-failed',
      'a found but unexecutable candidate must not be reported as no runtime found',
    )
    await assert.rejects(
      () => resolveRuntime({ dsh: '0.4.0-rc.1', cwd: project, pluginDir: project, env }),
      error => error.code === 'runtime-probe-failed',
    )
    const empty = path.join(root, 'empty')
    fs.mkdirSync(empty, { recursive: true })
    await assert.rejects(
      () => resolveRuntime({ cwd: empty, pluginDir: empty, env }),
      error => error.code === 'runtime-unavailable',
      'no candidates at all remains runtime-unavailable',
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('runtime: auto-detects a DSH shim on PATH and picks the highest supported version', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-runtime-path-'))
  try {
    const binDir = path.join(root, 'bin')
    const pkg = path.join(binDir, 'node_modules', '@deepseek-ai', 'dsh')
    writeFakeDsh(pkg, '0.3.0-rc.5')
    fs.writeFileSync(path.join(binDir, process.platform === 'win32' ? 'dsh.cmd' : 'dsh'), 'node "%~dp0node_modules/@deepseek-ai/dsh/lib/bin.js" %*\n')
    const env = { PATH: binDir, SystemRoot: process.env.SystemRoot, PATHEXT: process.env.PATHEXT }
    const runtime = await resolveRuntime({ cwd: root, pluginDir: root, env })
    assert.equal(runtime.kind, 'node')
    assert.equal(runtime.version, '0.3.0-rc.5')
    assert.equal(runtime.source, 'path')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('runtime: classifies DeepSeek Harness desktop exe and resources/runtime shim', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-runtime-desktop-'))
  try {
    const install = path.join(root, 'DeepSeek Harness')
    fs.mkdirSync(path.join(install, 'resources', 'runtime', 'cli', 'bin'), { recursive: true })
    const exe = path.join(install, process.platform === 'win32' ? 'DeepSeek Harness.exe' : 'DeepSeek Harness')
    fs.writeFileSync(exe, 'fake exe')
    fs.writeFileSync(path.join(install, 'resources', 'app.asar'), 'fake asar')
    const desktop = describeRuntimePath(exe)
    assert.equal(desktop.kind, 'desktop')
    assert.equal(desktop.command, exe)
    assert.equal(desktop.env.ELECTRON_RUN_AS_NODE, '1')
    assert.ok(desktop.argsPrefix[0] === '--expose-internals')
    assert.ok(desktop.argsPrefix[1].replace(/\\/g, '/').endsWith('/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'))
    const shim = path.join(install, 'resources', 'runtime', 'cli', 'bin', process.platform === 'win32' ? 'dsh.cmd' : 'dsh')
    fs.writeFileSync(shim, '@echo off\r\n"%~dp0..\\..\\..\\..\\DeepSeek Harness.exe" --expose-internals "%~dp0..\\..\\..\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js" %*\r\n')
    const fromShim = describeRuntimePath(shim)
    assert.equal(fromShim.kind, 'desktop')
    assert.equal(fromShim.command, exe)
    // Electron's patched fs exposes app.asar as a virtual directory rather than a file.
    const install2 = path.join(root, 'DeepSeek Harness 2')
    fs.mkdirSync(path.join(install2, 'resources', 'app.asar'), { recursive: true })
    const exe2 = path.join(install2, process.platform === 'win32' ? 'DeepSeek Harness.exe' : 'DeepSeek Harness')
    fs.writeFileSync(exe2, 'fake exe')
    const desktopFromDirAsar = describeRuntimePath(exe2)
    assert.equal(desktopFromDirAsar.kind, 'desktop')
    assert.equal(desktopFromDirAsar.env.ELECTRON_RUN_AS_NODE, '1')
    // Plain Node cannot stat a path inside app.asar, but the path still locates
    // the sibling executable and is accepted without extracting the archive.
    const asarChild = path.join(install2, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh')
    const fromAsarChild = describeRuntimePath(asarChild)
    assert.equal(fromAsarChild.kind, 'desktop')
    assert.equal(fromAsarChild.command, exe2)

    // A desktop candidate needs the executable itself, not only resources/app.asar.
    const missingExe = path.join(root, 'Missing Exe')
    fs.mkdirSync(path.join(missingExe, 'resources', 'app.asar'), { recursive: true })
    assert.equal(describeRuntimePath(path.join(missingExe, 'resources')), undefined)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

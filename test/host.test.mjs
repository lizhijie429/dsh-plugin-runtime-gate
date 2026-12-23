import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { normalizeConfig, liveConfigValues } from '../lib/config.mjs'
import { buildStatusBoard, countStatuses, discoverInstalledPlugins, isSafePackageName, readDshVersion, resolveRuntimeArg } from '../lib/host-status.mjs'
import { API_PATH, CLIENT_HEADER, createApiHandler, createVerifyController, isLoopbackHost, parseVerifyOutput, registerSettingsWeb } from '../lib/settings-api.mjs'
import { finalizeReceipt, RECEIPT_KIND } from '../lib/receipt.mjs'
import { upsertReceipt } from '../lib/registry.mjs'

function makeReceipt(name, version, dshVersion, overrides = {}) {
  return finalizeReceipt({
    schemaVersion: 1,
    kind: RECEIPT_KIND,
    runner: { name: 'dsh-plugin-runtime-gate', version: '0.1.0', profile: 'headless', nodeVersion: process.version },
    subject: { name, version, enginesDsh: '^0.3.0-rc.4', tarballSha512: 'sha512-x', filesSha256: 'sha256:' + name, fileCount: 2, manifestKind: ['bundle'], sourceType: 'installed-dir', packedBy: 'direct' },
    runtime: { dshVersion, platform: process.platform, arch: process.arch, nodeVersion: process.version },
    startedAt: '2026-12-22T10:00:00.000Z',
    durationMs: 100,
    declared: { range: '^0.3.0-rc.4', peerRanges: null, admitted: true, source: 'dsh-install' },
    verdict: 'pass',
    highestLevel: 'L3',
    checks: [{ id: 'L1.install', level: 'L1', status: 'pass' }, { id: 'L3.loop', level: 'L3', status: 'pass' }],
    observations: { hookEventsSeen: [], hookCounts: {}, targetEntries: [], probeToolCount: 1, toolResultIsError: false, workspaceChanges: [], mockMainRequests: 2, mockAuxiliaryRequests: 0, scenarios: [] },
    warnings: [],
    ...overrides,
  })
}

function writePackage(dir, manifest) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest))
}

function makeHostFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-host-'))
  const home = path.join(root, 'dsh-home')
  const profileDir = path.join(home, 'profiles', 'desktop')
  fs.mkdirSync(path.join(profileDir, 'node_modules'), { recursive: true })
  writePackage(path.join(profileDir, 'node_modules', '@scope', 'bundle'), { name: '@scope/bundle', version: '2.0.0', dsh: { bundle: { patch: './p.yml' }, client: { platform: 'web' } } })
  writePackage(path.join(profileDir, 'node_modules', 'plain-plugin'), { name: 'plain-plugin', version: '1.2.3', main: 'index.mjs' })
  writePackage(path.join(root, 'dsh-anchor'), { name: '@deepseek-ai/dsh', version: '0.3.0-rc.4' })
  writePackage(path.join(profileDir, 'node_modules', 'dsh-plugin-runtime-gate'), { name: 'dsh-plugin-runtime-gate', version: '0.1.0', dsh: { bundle: {} } })
  fs.writeFileSync(path.join(profileDir, 'package.json'), JSON.stringify({ name: 'profile', private: true, dependencies: { '@deepseek-ai/dsh': '0.3.0-rc.4', '@scope/bundle': '2.0.0', 'plain-plugin': '1.2.3', 'dsh-plugin-runtime-gate': '0.1.0' }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@scope/bundle', 'dsh-plugin-runtime-gate'] } } }))
  const ctx = {
    profileContext: { dir: profileDir, installAnchor: path.join(root, 'dsh-anchor', 'package.json'), cwd: root },
    get(name) {
      if (name === 'pluginManager') return { async listBundles() { return [
        { name: '@scope/bundle', installed: true, enabled: true, version: '2.0.0' },
        { name: 'dsh-plugin-runtime-gate', installed: true, enabled: true, version: '0.1.0' },
        { name: '@deepseek-ai/dsh-base', installed: true, enabled: true },
      ] } }
      if (name === 'loader') return { entries() { return [
        { options: { name: '@scope/bundle' }, disabled: false, fiber: { state: 2 } },
        { options: { name: 'plain-plugin' }, disabled: true, fiber: { state: 0 } },
        { options: { name: 'dsh-plugin-runtime-gate' }, disabled: false, fiber: { state: 2 } },
      ] } }
      return undefined
    },
  }
  return { root, home, profileDir, ctx, anchor: path.join(root, 'dsh-anchor', 'package.json') }
}

test('host-status: safe package names, anchor version and runtime argument', () => {
  const fixture = makeHostFixture()
  try {
    assert.equal(isSafePackageName('@scope/pkg-name'), true)
    assert.equal(isSafePackageName('plain_plugin'), true)
    assert.equal(isSafePackageName('../evil'), false)
    assert.equal(isSafePackageName('@scope/../evil'), false)
    assert.equal(readDshVersion(fixture.ctx), '0.3.0-rc.4')
    assert.equal(readDshVersion({}, { DSH_RUNTIME_GATE_DSH_VERSION: '0.3.1' }), '0.3.1')
    assert.equal(resolveRuntimeArg(fixture.ctx, { runtimePath: '  ' }), fixture.anchor)
    assert.equal(resolveRuntimeArg(fixture.ctx, { runtimePath: 'D:\\custom\\dsh' }), 'D:\\custom\\dsh')
    assert.equal(resolveRuntimeArg({}, {}), undefined)
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('host-status: discovers installed third-party plugins and excludes official/self packages', async () => {
  const fixture = makeHostFixture()
  try {
    const plugins = await discoverInstalledPlugins({ ctx: fixture.ctx, profileDir: fixture.profileDir })
    assert.deepEqual(plugins.map(plugin => plugin.name), ['@scope/bundle', 'plain-plugin'])
    const bundle = plugins[0]
    assert.equal(bundle.version, '2.0.0')
    assert.deepEqual(bundle.kinds, ['bundle', 'client'])
    assert.equal(bundle.active, true)
    assert.equal(bundle.enabled, true)
    assert.equal(bundle.availableForVerify, true)
    const plain = plugins[1]
    assert.deepEqual(plain.kinds, ['plain'])
    assert.equal(plain.active, false)
    assert.equal(plain.enabled, false)
    assert.equal(plain.availableForVerify, true)
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('host-status: status board joins receipts by exact tuple, detects stale and aggregates counts', async () => {
  const fixture = makeHostFixture()
  const stateDir = path.join(fixture.home, 'runtime-gate')
  try {
    upsertReceipt(stateDir, makeReceipt('@scope/bundle', '2.0.0', '0.3.0-rc.4'))
    upsertReceipt(stateDir, makeReceipt('plain-plugin', '1.2.3', '0.3.0-rc.1'))
    const board = await buildStatusBoard({ ctx: fixture.ctx, config: normalizeConfig({ maxAgeDays: 7 }), stateDir, env: { DSH_HOME: fixture.home }, now: Date.parse('2026-12-23T10:00:00.000Z') })
    assert.equal(board.currentDshVersion, '0.3.0-rc.4')
    assert.equal(board.plugins.length, 2)
    const bundle = board.plugins.find(plugin => plugin.name === '@scope/bundle')
    const plain = board.plugins.find(plugin => plugin.name === 'plain-plugin')
    assert.equal(bundle.status, 'verified-loop')
    assert.equal(plain.status, 'stale')
    assert.ok(plain.reasons.includes('dsh-version-changed'))
    assert.equal(board.summary.verified, 1)
    assert.equal(board.summary.stale, 1)
    assert.equal(board.summary.unverified, 0)
    assert.equal(countStatuses([{ status: 'aged' }, { status: 'failed' }, { status: 'inconclusive' }, { status: 'boot-only' }]).aged, 1)
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('host controller: getStatus, config save/reset, conflict and missing editor feedback', async () => {
  const fixture = makeHostFixture()
  let state = { enabled: true, maxAgeDays: 7, autoVerify: 'off', runtimePath: '', keepHistory: 50 }
  const edits = []
  const ctx = {
    ...fixture.ctx,
    fiber: { entry: { id: 'runtime-gate' } },
    get(name) {
      if (name === 'configEditor') return { async edit(entry, updater) { const next = updater(state, { enabled: true, maxAgeDays: 7, autoVerify: 'off', runtimePath: '', keepHistory: 50 }); edits.push({ entry, next }); state = next } }
      return fixture.ctx.get(name)
    },
  }
  const env = { Path: process.env.Path, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DSH_HOME: fixture.home }
  const controller = createVerifyController({ ctx, configNow: () => normalizeConfig(state), env, stateDir: path.join(fixture.home, 'runtime-gate'), spawn: async () => ({ ok: true, code: 0, stdout: '', stderr: '' }), cliPath: 'fake-cli.mjs', node: { command: 'fake-node', env: {} } })
  try {
    const status = await controller.getStatus()
    assert.equal(status.ok, true)
    assert.equal(status.plugins.length, 2)
    assert.equal(status.fields.length, 5)
    assert.equal(status.running, null)
    const saved = await controller.saveConfig({ maxAgeDays: 30, autoVerify: 'on-stale' }, liveConfigValues(state))
    assert.equal(saved.ok, true)
    assert.equal(state.maxAgeDays, 30)
    assert.equal(state.autoVerify, 'on-stale')
    assert.equal(edits.length, 1)
    const staleBase = await controller.saveConfig({ maxAgeDays: 10 }, { ...liveConfigValues(state), maxAgeDays: 7 })
    assert.equal(staleBase.ok, false)
    assert.equal(staleBase.status, 409)
    assert.deepEqual(staleBase.fields, ['maxAgeDays'])
    const invalid = await controller.saveConfig({ maxAgeDays: 0 }, liveConfigValues(state))
    assert.equal(invalid.status, 400)
    const reset = await controller.resetConfig()
    assert.equal(reset.ok, true)
    assert.equal(state.maxAgeDays, 7)
    assert.equal(state.autoVerify, 'off')
    const noEditor = createVerifyController({ ctx: fixture.ctx, configNow: () => normalizeConfig(state), env, stateDir: path.join(fixture.home, 'runtime-gate') })
    assert.equal((await noEditor.saveConfig({ maxAgeDays: 20 }, liveConfigValues(state))).status, 501)
    noEditor.dispose()
  } finally {
    controller.dispose()
    fs.rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('host controller: allows only discovered installed plugins, rejects concurrency and records lastRun', async () => {
  const fixture = makeHostFixture()
  const env = { Path: process.env.Path, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DSH_HOME: fixture.home }
  let release
  const gate = new Promise(resolve => { release = resolve })
  const calls = []
  const receipt = makeReceipt('@scope/bundle', '2.0.0', '0.3.0-rc.4')
  const spawn = async (command, args, options) => {
    calls.push({ command, args, options })
    await gate
    return { ok: true, code: 0, timedOut: false, stdout: JSON.stringify(receipt), stderr: '', error: undefined }
  }
  let config = normalizeConfig({ runtimePath: 'D:\\explicit\\dsh' })
  const controller = createVerifyController({ ctx: fixture.ctx, configNow: () => config, env, stateDir: path.join(fixture.home, 'runtime-gate'), spawn, cliPath: 'C:\\plugin\\bin.mjs', node: { command: 'fake-node', env: { ELECTRON_RUN_AS_NODE: '1' } } })
  try {
    assert.equal((await controller.startVerify('../../etc/passwd')).status, 400)
    assert.equal((await controller.startVerify('not-installed')).status, 404)
    config = normalizeConfig({ enabled: false })
    assert.equal((await controller.startVerify('@scope/bundle')).status, 403)
    config = normalizeConfig({ runtimePath: 'D:\\explicit\\dsh' })
    const started = await controller.startVerify('@scope/bundle')
    assert.equal(started.ok, true)
    assert.equal(started.status, 202)
    const busy = await controller.startVerify('plain-plugin')
    assert.equal(busy.status, 409)
    assert.equal((await controller.getStatus()).running.name, '@scope/bundle')
    release()
    await new Promise(resolve => setTimeout(resolve, 30))
    const after = await controller.getStatus()
    assert.equal(after.running, null)
    assert.equal(after.lastRun.name, '@scope/bundle')
    assert.equal(after.lastRun.ok, true)
    assert.equal(after.lastRun.verdict, 'pass')
    assert.equal(calls.length, 1)
    const call = calls[0]
    assert.equal(call.command, 'fake-node')
    assert.equal(call.options.env.ELECTRON_RUN_AS_NODE, '1')
    assert.equal(call.args[0], 'C:\\plugin\\bin.mjs')
    assert.equal(call.args[1], 'verify')
    assert.equal(call.args[2], path.join(fixture.profileDir, 'node_modules', '@scope', 'bundle'))
    for (const flag of ['--installed', '--register', '--json', '--dsh']) assert.ok(call.args.includes(flag), 'missing ' + flag)
    assert.ok(!call.args.includes('plain-plugin'))
    assert.equal((await controller.cancelVerify()).status, 409)
  } finally {
    controller.dispose()
    fs.rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('host controller: autoVerify on-stale only re-verifies plugins with stale receipts', async () => {
  const fixture = makeHostFixture()
  const stateDir = path.join(fixture.home, 'runtime-gate')
  upsertReceipt(stateDir, makeReceipt('plain-plugin', '1.2.3', '0.3.0-rc.1'))
  const calls = []
  const env = { Path: process.env.Path, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DSH_HOME: fixture.home }
  const controller = createVerifyController({ ctx: fixture.ctx, configNow: () => normalizeConfig({ autoVerify: 'on-stale' }), env, stateDir, spawn: async (command, args) => { calls.push(args); return { ok: true, code: 0, stdout: '{}', stderr: '' } }, cliPath: 'cli.mjs', node: { command: 'node', env: {} } })
  try {
    await controller.autoVerifyOnce()
    assert.equal(calls.length, 1)
    assert.equal(calls[0][2], path.join(fixture.profileDir, 'node_modules', 'plain-plugin'))
    await new Promise(resolve => setTimeout(resolve, 30))
  } finally {
    controller.dispose()
    fs.rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('settings API: loopback detection, header/origin checks, auth admission and action routing', async () => {
  for (const host of ['127.0.0.1', '127.1.2.3', '::1', '[::1]', '::ffff:127.0.0.1', 'localhost']) assert.equal(isLoopbackHost(host), true, host)
  for (const host of ['0.0.0.0', '192.168.1.5', '::', 'example.com', '']) assert.equal(isLoopbackHost(host), false, host)
  assert.equal(parseVerifyOutput('{"kind":"dsh-plugin-runtime-gate/receipt","verdict":"pass"}').verdict, 'pass')
  assert.equal(parseVerifyOutput('not json'), undefined)

  const calls = []
  const controller = {
    async getStatus() { return { ok: true, plugins: [] } },
    async saveConfig(values, base) { calls.push({ action: 'save', values, base }); return { ok: true, status: 200 } },
    async resetConfig() { calls.push({ action: 'reset' }); return { ok: true, status: 200 } },
    async startVerify(name) { calls.push({ action: 'verify', name }); return { ok: true, status: 202 } },
    cancelVerify() { calls.push({ action: 'cancel' }); return { ok: true, status: 200 } },
  }
  const ctx = { get(name) { if (name === 'webServer') return { protocol: 'http:' }; if (name === 'connection') return { admit() { return { peer: { principal: { kind: 'user' } } } } }; return undefined } }
  const handler = createApiHandler({ ctx, controller })

  function fakeReq({ method = 'GET', headers = {}, body } = {}) {
    const stream = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    stream.method = method
    stream.url = API_PATH
    stream.headers = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]))
    return stream
  }
  function fakeRes() {
    return { status: null, headers: null, body: '', writeHead(status, headers) { this.status = status; this.headers = headers }, end(text) { this.body += text ?? '' }, json() { return JSON.parse(this.body) } }
  }
  async function invoke(req) { const res = fakeRes(); await handler(req, res, { principal: { kind: 'user' } }); return res }

  const header = { [CLIENT_HEADER]: '1', host: '127.0.0.1:3000' }
  const okGet = await invoke(fakeReq({ headers: header }))
  assert.equal(okGet.status, 200)
  assert.equal(okGet.headers['Cache-Control'], 'no-store')
  assert.equal(okGet.json().ok, true)
  assert.equal((await invoke(fakeReq({ headers: { host: '127.0.0.1:3000' } }))).status, 403)
  assert.equal((await invoke(fakeReq({ headers: { ...header, origin: 'http://evil.example' } }))).status, 403)
  const sameOrigin = await invoke(fakeReq({ headers: { ...header, origin: 'http://127.0.0.1:3000' } }))
  assert.equal(sameOrigin.status, 200)
  const save = await invoke(fakeReq({ method: 'POST', headers: header, body: { action: 'save-config', values: { maxAgeDays: 9 }, base: { maxAgeDays: 7 } } }))
  assert.equal(save.status, 200)
  assert.deepEqual(calls[0], { action: 'save', values: { maxAgeDays: 9 }, base: { maxAgeDays: 7 } })
  assert.equal((await invoke(fakeReq({ method: 'POST', headers: header, body: { action: 'verify', name: '@scope/bundle' } }))).status, 202)
  assert.equal((await invoke(fakeReq({ method: 'POST', headers: header, body: { action: 'unknown' } }))).status, 400)
  assert.equal((await invoke(fakeReq({ method: 'POST', headers: header, body: null }))).status, 400)
  assert.equal((await invoke(fakeReq({ method: 'DELETE', headers: header }))).status, 405)
  const unauthCtx = { get(name) { if (name === 'connection') return { admit() { return { rejection: 401 } } }; return undefined } }
  const unauthHandler = createApiHandler({ ctx: unauthCtx, controller })
  const unauthRes = fakeRes()
  await unauthHandler(fakeReq({ headers: header }), unauthRes, {})
  assert.equal(unauthRes.status, 401)
})

test('settings API: registerSettingsWeb only registers on loopback with auth required', () => {
  const routes = []
  function makeCtx(host) {
    const ctx = {
      get(name) { if (name === 'webServer') return { host }; return undefined },
      inject(deps, callback) {
        const sub = {
          webServer: { host, register(route) { routes.push(route); return () => {} } },
          effect(fn) { fn() },
        }
        callback(sub)
      },
    }
    return ctx
  }
  registerSettingsWeb(makeCtx('0.0.0.0'), { controller: {}, log: () => {} })
  assert.equal(routes.length, 0)
  registerSettingsWeb(makeCtx('127.0.0.1'), { controller: {}, log: () => {} })
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, '/runtime-gate/api')
  assert.equal(routes[0].auth, 'required')
  assert.equal(routes[0].kind, 'exact')
  assert.equal(typeof routes[0].handler, 'function')
})


import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { normalizeConfig } from '../lib/config.mjs'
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
    summary: { checkCounts: { pass: 2, fail: 0, inconclusive: 0, skip: 0 }, scenarioCount: 0, configuredScenarios: false },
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
      if (name === 'pluginManager') {
        return { async listBundles() {
          return [
            { name: '@scope/bundle', installed: true, enabled: true, version: '2.0.0' },
            { name: 'dsh-plugin-runtime-gate', installed: true, enabled: true, version: '0.1.0' },
            { name: '@deepseek-ai/dsh-base', installed: true, enabled: true },
          ]
        } }
      }
      if (name === 'loader') {
        return { entries() {
          return [
            { options: { name: '@scope/bundle' }, disabled: false, fiber: { state: 2 } },
            { options: { name: 'plain-plugin' }, disabled: true, fiber: { state: 0 } },
            { options: { name: 'dsh-plugin-runtime-gate' }, disabled: false, fiber: { state: 2 } },
          ]
        } }
      }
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

test('host controller: status board exposes live config and no custom config mutation API', async () => {
  const fixture = makeHostFixture()
  const env = { Path: process.env.Path, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DSH_HOME: fixture.home }
  const controller = createVerifyController({ ctx: fixture.ctx, configNow: () => normalizeConfig({ maxAgeDays: 14, autoVerify: 'on-stale' }), env, stateDir: path.join(fixture.home, 'runtime-gate'), spawn: async () => ({ ok: true, code: 0, stdout: '', stderr: '' }), cliPath: 'fake-cli.mjs', node: { command: 'fake-node', env: {} } })
  try {
    const status = await controller.getStatus()
    assert.equal(status.ok, true)
    assert.equal(status.plugins.length, 2)
    assert.equal(status.fields.length, 6)
    assert.equal(status.config.maxAgeDays, 14)
    assert.equal(status.config.autoVerify, 'on-stale')
    assert.equal(status.defaults.maxAgeDays, 7)
    assert.equal(status.running, null)
    assert.equal(controller.saveConfig, undefined, 'config persistence belongs to ctx.configForms, not a side HTTP API')
    assert.equal(controller.resetConfig, undefined)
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
    config = normalizeConfig({ runtimePath: 'D:\\explicit\\dsh', keepHistory: 9 })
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
    assert.equal(after.lastRun.cancelled, false)
    assert.equal(after.lastRun.verdict, 'pass')
    assert.equal(calls.length, 1)
    const call = calls[0]
    assert.equal(call.command, 'fake-node')
    assert.equal(call.options.env.ELECTRON_RUN_AS_NODE, '1')
    assert.equal(call.args[0], 'C:\\plugin\\bin.mjs')
    assert.equal(call.args[1], 'verify')
    assert.equal(call.args[2], path.join(fixture.profileDir, 'node_modules', '@scope', 'bundle'))
    for (const flag of ['--installed', '--register', '--json', '--dsh']) assert.ok(call.args.includes(flag), 'missing ' + flag)
    const keepHistoryIndex = call.args.indexOf('--keep-history')
    assert.ok(keepHistoryIndex >= 0, 'host-triggered verification must forward keepHistory')
    assert.equal(call.args[keepHistoryIndex + 1], '9', 'the configured receipt cap must reach the CLI')
    assert.ok(!call.args.includes('plain-plugin'))
    assert.equal((await controller.cancelVerify()).status, 409)
  } finally {
    controller.dispose()
    fs.rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('host controller: cancel requested before the child handle arrives still cancels the job', async () => {
  const fixture = makeHostFixture()
  const env = { Path: process.env.Path, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DSH_HOME: fixture.home }
  let release
  const gate = new Promise(resolve => { release = resolve })
  let spawnOptions
  const spawn = async (_command, _args, options) => {
    spawnOptions = options
    return gate.then(() => ({ ok: false, code: null, signal: 'SIGTERM', timedOut: false, stdout: '', stderr: '', error: undefined }))
  }
  const controller = createVerifyController({ ctx: fixture.ctx, configNow: () => normalizeConfig({}), env, stateDir: path.join(fixture.home, 'runtime-gate'), spawn, cliPath: 'fake-cli.mjs', node: { command: 'fake-node', env: {} } })
  try {
    const started = await controller.startVerify('@scope/bundle')
    assert.equal(started.status, 202)
    assert.equal(controller.cancelVerify().ok, true)
    spawnOptions.onChild({ pid: undefined, kill() {} })
    release()
    await new Promise(resolve => setTimeout(resolve, 30))
    const status = await controller.getStatus()
    assert.equal(status.running, null)
    assert.equal(status.lastRun.cancelled, true)
    assert.equal(status.lastRun.ok, false)
    assert.equal(status.lastRun.message, 'verification cancelled')
  } finally {
    controller.dispose()
    fs.rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('host controller: autoVerify on-stale re-verifies a stale receipt once and does not loop on the same stale evidence', async () => {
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
    await controller.autoVerifyOnce()
    assert.equal(calls.length, 1, 'the same stale receipt must not trigger an infinite auto-verify loop')
  } finally {
    controller.dispose()
    fs.rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('settings API: loopback detection, header/origin checks, auth admission and action routing', async () => {
  for (const host of ['127.0.0.1', '127.1.2.3', '::1', '[::1]', '::ffff:127.0.0.1', 'localhost']) assert.equal(isLoopbackHost(host), true, host)
  for (const host of ['0.0.0.0', '192.168.1.5', '::', 'example.com', '']) assert.equal(isLoopbackHost(host), false, host)
  const validReceipt = makeReceipt('demo', '1.0.0', '0.3.0-rc.4')
  assert.equal(parseVerifyOutput(JSON.stringify(validReceipt)).verdict, 'pass')
  assert.equal(parseVerifyOutput(JSON.stringify({ ...validReceipt, verdict: 'fail' })), undefined, 'tampered stdout receipt is ignored')
  assert.equal(parseVerifyOutput('not json'), undefined)

  const calls = []
  const controller = {
    async getStatus() { return { ok: true, plugins: [] } },
    async startVerify(name) { calls.push({ action: 'verify', name }); return { ok: true, status: 202 } },
    cancelVerify() { calls.push({ action: 'cancel' }); return { ok: true, status: 200 } },
  }
  const strictCtx = {
    get(name) { if (name === 'webServer') return { protocol: 'http:' }; if (name === 'connection') return { admit() { return { peer: { principal: { kind: 'user' } } } } }; return undefined },
    get webServer() { throw new Error('cannot get property "webServer" without inject') },
    get connection() { throw new Error('cannot get property "connection" without inject') },
  }
  const handler = createApiHandler({ ctx: strictCtx, controller })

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
  const verify = await invoke(fakeReq({ method: 'POST', headers: header, body: { action: 'verify', name: '@scope/bundle' } }))
  assert.equal(verify.status, 202)
  assert.deepEqual(calls[0], { action: 'verify', name: '@scope/bundle' })
  const cancel = await invoke(fakeReq({ method: 'POST', headers: header, body: { action: 'cancel' } }))
  assert.equal(cancel.status, 200)
  assert.deepEqual(calls[1], { action: 'cancel' })
  const removedConfigAction = await invoke(fakeReq({ method: 'POST', headers: header, body: { action: 'save-config', values: { maxAgeDays: 9 }, base: {} } }))
  assert.equal(removedConfigAction.status, 400, 'configuration writes go through DSH configForms, not this API')
  assert.equal((await invoke(fakeReq({ method: 'POST', headers: header, body: { action: 'unknown' } }))).status, 400)
  assert.equal((await invoke(fakeReq({ method: 'POST', headers: header, body: null }))).status, 400)
  assert.equal((await invoke(fakeReq({ method: 'DELETE', headers: header }))).status, 405)
  const unauthCtx = {
    get(name) { if (name === 'connection') return { admit() { return { rejection: 401 } } }; return undefined },
    get webServer() { throw new Error('cannot get property "webServer" without inject') },
    get connection() { throw new Error('cannot get property "connection" without inject') },
  }
  const unauthHandler = createApiHandler({ ctx: unauthCtx, controller })
  const unauthRes = fakeRes()
  await unauthHandler(fakeReq({ headers: header }), unauthRes, {})
  assert.equal(unauthRes.status, 401)
  assert.equal(unauthRes.json().error, 'dsh web authentication required', 'missing peer must fail closed as 401, not 500')
})

test('settings API: registerSettingsWeb only registers on loopback with auth required', async () => {
  const routes = []
  function makeCtx(host) {
    return {
      get(name) { if (name === 'webServer') return { host }; return undefined },
      get webServer() { throw new Error('cannot get property "webServer" without inject') },
      get connection() { throw new Error('cannot get property "connection" without inject') },
      inject(deps, callback) {
        const sub = {
          webServer: { host, register(route) { routes.push(route); return () => {} } },
          get(name) {
            if (name === 'webServer') return { host, protocol: 'http:' }
            if (name === 'connection') return { admit() { return { peer: { principal: { kind: 'user' } } } } }
            return undefined
          },
          effect(fn) { fn() },
        }
        callback(sub)
      },
    }
  }
  const controller = { async getStatus() { return { ok: true, plugins: [] } } }
  registerSettingsWeb(makeCtx('0.0.0.0'), { controller, log: () => {} })
  assert.equal(routes.length, 0)
  registerSettingsWeb(makeCtx('127.0.0.1'), { controller, log: () => {} })
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, '/runtime-gate/api')
  assert.equal(routes[0].auth, 'required')
  assert.equal(routes[0].kind, 'exact')
  assert.equal(typeof routes[0].handler, 'function')
  const res = { status: null, body: '', writeHead(status) { this.status = status }, end(text) { this.body += text ?? '' } }
  await routes[0].handler({ method: 'GET', url: API_PATH, headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', [CLIENT_HEADER]: '1' } }, res, { principal: { kind: 'user' } })
  assert.equal(res.status, 200, 'the handler must use the injected sub context for service reads')
  assert.equal(JSON.parse(res.body).ok, true)
})


test('Host entry: loader/volatile-update re-arms autoVerify and the read-only tool rejects unknown actions', async () => {
  const { apply } = await import('../index.mjs')
  const { createRuntimeGateTool } = await import('../lib/tool.mjs')
  const originalSetTimeout = globalThis.setTimeout
  const scheduled = []
  globalThis.setTimeout = (fn, ms) => { scheduled.push(ms); return { unref() {} } }
  let dispose
  try {
    let state = { autoVerify: 'off' }
    const handlers = new Map()
    const ctx = {
      on(event, handler) { handlers.set(event, handler) },
      effect(fn) { dispose = fn(); return dispose },
      logger: { info() {} },
    }
    apply(ctx, { get: () => state })
    assert.equal(scheduled.length, 0, 'off does not schedule auto-verification')
    assert.ok(handlers.has('plugin-manager/changed'))
    assert.ok(handlers.has('loader/volatile-update'))
    state = { autoVerify: 'on-stale' }
    handlers.get('loader/volatile-update')()
    assert.deepEqual(scheduled, [1500], 'a volatile config edit reschedules without remounting')
    const tool = createRuntimeGateTool({ controller: { async getStatus() { return { ok: true, plugins: [], summary: {}, currentDshVersion: '0.3.0-rc.4' } } } })
    const invalid = await tool.execute({ action: 'bogus' })
    assert.equal(invalid.ok, false)
    assert.match(invalid.text, /action must be status or list/)
    const listed = await tool.execute({ action: 'list' })
    assert.equal(listed.ok, true)
  } finally {
    globalThis.setTimeout = originalSetTimeout
    if (typeof dispose === 'function') dispose()
  }
})

test('host controller: simultaneous startVerify calls reserve the slot before the async board lookup', async () => {
  const fixture = makeHostFixture()
  const env = { Path: process.env.Path, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DSH_HOME: fixture.home }
  let release
  const gate = new Promise(resolve => { release = resolve })
  let calls = 0
  const spawn = async () => {
    calls += 1
    await gate
    return { ok: true, code: 0, timedOut: false, stdout: '', stderr: '', error: undefined }
  }
  const controller = createVerifyController({ ctx: fixture.ctx, configNow: () => normalizeConfig({}), env, stateDir: path.join(fixture.home, 'runtime-gate'), spawn, cliPath: 'fake-cli.mjs', node: { command: 'fake-node', env: {} } })
  try {
    const [first, second] = await Promise.all([
      controller.startVerify('@scope/bundle'),
      controller.startVerify('@scope/bundle'),
    ])
    assert.deepEqual([first.status, second.status].sort(), [202, 409])
    assert.equal(calls, 1, 'only the reserved job may spawn a child')
    assert.equal((await controller.getStatus()).running.name, '@scope/bundle')
    release()
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal((await controller.getStatus()).running, null)
  } finally {
    release()
    controller.dispose()
    fs.rmSync(fixture.root, { recursive: true, force: true })
  }
})

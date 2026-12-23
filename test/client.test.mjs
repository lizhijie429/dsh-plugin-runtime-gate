import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const SOURCE = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'lib', 'client.js'), 'utf8')

function loadClient() {
  let captured
  const fakeWindow = { __ModuleLoader__: { load(spec) { captured = spec } } }
  new Function('window', SOURCE)(fakeWindow)
  assert.ok(captured !== undefined, 'client must call window.__ModuleLoader__.load')
  const fakeReact = {
    createElement(type, props, ...children) { return { type, props: props || {}, children } },
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
    useEffect() {},
  }
  const exports = captured.factory(name => { if (name === 'react') return fakeReact; throw new Error('unexpected require ' + name) })
  return { captured, exports, fakeReact }
}

function collectText(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const item of node) collectText(item, out); return out }
  if (typeof node === 'object') {
    if (node.children) for (const child of node.children) collectText(child, out)
    if (node.props && typeof node.props.children !== 'undefined') collectText(node.props.children, out)
  }
  return out
}

test('client: module id, exports, locale dictionaries and slot registrations', () => {
  const { captured, exports } = loadClient()
  assert.equal(captured.id, 'dsh-plugin-runtime-gate')
  assert.equal(exports.NS, 'settings.runtime-gate')
  assert.deepEqual(exports.inject, ['slots', 'locale'])
  const settings = exports.__settings
  assert.equal(settings.API, '/runtime-gate/api')
  assert.equal(settings.CLIENT_HEADER, 'X-Runtime-Gate')
  assert.equal(settings.zh.label, '运行时门禁')
  assert.equal(settings.en.label, 'Runtime Gate')
  assert.deepEqual(Object.keys(settings.zh).sort(), Object.keys(settings.en).sort(), 'zh/en dictionaries must stay in sync')
  for (const key of ['title', 'subtitle', 'unofficial', 'verify', 'copyCommand', 'confirmVerify', 'fieldAutoVerifyHint']) assert.ok(typeof settings.zh[key] === 'string' && settings.zh[key].length > 0, key)

  const registered = { locale: null, slots: [], effects: [] }
  const ctx = {
    locale: {
      bind(ns) { assert.equal(ns, 'settings.runtime-gate'); return key => key },
      register(ns, dict) { registered.locale = { ns, dict }; return () => {} },
    },
    slots: {
      inject(name, callback) { return callback() },
      register(meta, render) { registered.slots.push({ meta, render }); return () => {} },
    },
    effect(fn, label) { registered.effects.push(label); return fn() },
  }
  exports.apply(ctx)
  assert.equal(registered.locale.ns, 'settings.runtime-gate')
  assert.equal(registered.locale.dict.zh.title, '插件运行时门禁')
  assert.equal(registered.slots.length, 2)
  const icon = registered.slots.find(item => item.meta.name === 'settings.section.icon')
  assert.equal(icon.meta.id, 'runtime-gate')
  const iconNode = icon.render({ size: 20, active: true })
  assert.match(iconNode.props.dangerouslySetInnerHTML.__html, /^<svg/)
  const section = registered.slots.find(item => item.meta.name === 'settings.section')
  assert.equal(section.meta.id, 'runtime-gate')
  assert.equal(section.meta.order, 90)
  assert.equal(section.meta.label(), 'label')
  const page = section.render()
  assert.equal(page.type, settings.RuntimeGatePage)
  assert.equal(typeof page.props.t, 'function')
})

test('client: pure draft helpers validate and detect changes', () => {
  const { exports } = loadClient()
  const s = exports.__settings
  const config = { enabled: true, maxAgeDays: 7, autoVerify: 'off', runtimePath: '', keepHistory: 50 }
  const draft = s.draftFromConfig(config)
  assert.deepEqual(draft, { enabled: true, maxAgeDays: '7', autoVerify: 'off', runtimePath: '', keepHistory: '50' })
  assert.equal(s.countDraftChanges(draft, config), 0)
  assert.deepEqual(s.draftValues(draft), { ok: true, values: config, errors: {} })
  assert.equal(s.draftValues({ ...draft, maxAgeDays: '0' }).ok, false)
  assert.equal(s.draftValues({ ...draft, maxAgeDays: '1.5' }).ok, false)
  assert.equal(s.draftValues({ ...draft, keepHistory: '501' }).ok, false)
  assert.equal(s.draftValues({ ...draft, autoVerify: 'always' }).values.autoVerify, 'off')
  assert.equal(s.draftValues({ ...draft, runtimePath: '  /opt/dsh  ' }).values.runtimePath, '/opt/dsh')
  assert.equal(s.countDraftChanges({ ...draft, enabled: false, maxAgeDays: '30', autoVerify: 'on-stale', runtimePath: ' /x ', keepHistory: '10' }, config), 5)
})

test('client: status labels, hashes, kind labels, evidence and CLI command helpers', () => {
  const { exports } = loadClient()
  const s = exports.__settings
  const t = key => key
  assert.equal(s.statusMeta('verified-loop').tone, 'ok')
  assert.equal(s.statusMeta('unknown-state').tone, 'neutral')
  assert.equal(s.reasonLabel(t, 'dsh-version-changed'), 'reason_dsh')
  assert.equal(s.reasonLabel(t, 'custom'), 'custom')
  assert.equal(s.shortHash('sha256:' + 'a'.repeat(64)), 'aaaaaaaaaaaa…')
  assert.equal(s.shortHash('sha512-' + 'b'.repeat(32)), 'bbbbbbbbbbbb…')
  assert.equal(s.kindLabels(t, ['bundle', 'client']), 'kindBundle + kindClient')
  assert.equal(s.kindLabels(t, []), 'kindPlain')
  assert.equal(s.formatTime('not-a-date'), 'not-a-date')
  assert.match(s.formatTime('2026-12-22T10:00:00.000Z'), /2026/)
  const command = s.cliCommand({ packageDir: 'C:\\plugins\\demo' })
  assert.match(command, /^npx dsh-plugin-runtime-gate verify /)
  assert.match(command, /--full --register$/)
  const evidence = s.evidenceText(key => s.zh[key] ?? key, { dshVersion: '0.3.0-rc.4', platform: 'win32', arch: 'x64', highestLevel: 'L4', startedAt: '2026-12-22T10:00:00.000Z' })
  assert.match(evidence, /0\.3\.0-rc\.4/)
  assert.match(evidence, /L4/)
  assert.equal(s.evidenceText(t, null), 'noEvidence')
  assert.equal(s.errorMessage(t, { invalidResponse: true }), 'unavailable')
  assert.equal(s.errorMessage(t, { status: 409 }), 'conflict')
  assert.match(s.errorMessage(t, { status: 500, payload: { error: 'boom' } }), /boom/)
})

test('client: page and plugin row render without hooks or browser globals', () => {
  const { exports } = loadClient()
  const s = exports.__settings
  const t = key => key
  const page = s.RuntimeGatePage({ t })
  assert.equal(page.type, 'div')
  assert.equal(page.props.className, 'rg-page')
  const text = collectText(page).join(' ' )
  assert.ok(text.includes('loading'))
  assert.ok(page.children.some(child => child && child.type === 'style'))

  const row = {
    name: '@scope/demo', version: '1.2.3', kinds: ['bundle'], availableForVerify: true, status: 'stale', reasons: ['dsh-version-changed'], receiptCount: 2,
    latest: { dshVersion: '0.3.0-rc.4', platform: 'win32', arch: 'x64', highestLevel: 'L3', startedAt: '2026-12-22T10:00:00.000Z', filesSha256: 'sha256:abc', receiptDigest: 'sha256:def', runnerVersion: '0.1.0' },
    packageDir: 'C:\\plugins\\demo',
  }
  const rendered = s.PluginRow({ t, row, running: null, busy: false, onVerify() {}, onCopy() {} })
  const rowText = collectText(rendered).join(' ')
  assert.ok(rowText.includes('@scope/demo'))
  assert.ok(rowText.includes('state_stale'))
  assert.ok(rowText.includes('reason_dsh'))
  assert.ok(rowText.includes('verify'))
})


import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'

const CLIENT_PATH = new URL('../lib/client.js', import.meta.url)
const PACKAGE_NAME = 'dsh-plugin-runtime-gate'
const NS = 'settings.runtime-gate'
const ROW_ID = 'runtime-gate'
const SOURCE = readFileSync(CLIENT_PATH, 'utf8')

const READY_VALUE = { enabled: false, showInSettings: true, maxAgeDays: 14, autoVerify: 'on-stale', runtimePath: 'D:\\dsh', keepHistory: 120 }

const BOARD = {
  ok: true,
  version: '0.1.0',
  currentDshVersion: '0.3.0-rc.4',
  registry: { receiptCount: 2, warningCount: 0 },
  summary: { verified: 1, bootOnly: 0, stale: 1, aged: 0, failed: 0, inconclusive: 0, unverified: 0 },
  plugins: [
    {
      name: '@scope/bundle', version: '2.0.0', kinds: ['bundle', 'client'], status: 'verified-loop', reasons: [],
      receiptCount: 1, availableForVerify: true, packageDir: 'C:\\plugins\\bundle', active: true, enabled: true,
      latest: { dshVersion: '0.3.0-rc.4', platform: 'win32', arch: 'x64', highestLevel: 'L3', startedAt: '2026-12-22T10:00:00.000Z', runnerVersion: '0.1.0', filesSha256: 'sha256:abcdef0123456789', receiptDigest: 'sha256:1234567890abcdef' },
    },
    {
      name: 'plain-plugin', version: '1.2.3', kinds: ['plain'], status: 'stale', reasons: ['dsh-version-changed'],
      receiptCount: 1, availableForVerify: true, packageDir: 'C:\\plugins\\plain', active: false, enabled: false,
      latest: { dshVersion: '0.3.0-rc.1', platform: 'win32', arch: 'x64', highestLevel: 'L2', startedAt: '2026-12-20T10:00:00.000Z', runnerVersion: '0.1.0', filesSha256: 'sha256:fedcba9876543210', receiptDigest: 'sha256:abcdef1234567890' },
    },
  ],
  running: null,
  lastRun: { name: '@scope/bundle', ok: true, cancelled: false, message: 'verification pass (highest L3)' },
}

function plain(value) { return JSON.parse(JSON.stringify(value)) }

function makeFakeReact(states = new Map()) {
  let cursor = 0
  return {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children } },
    useState(initial) {
      const index = cursor++
      const value = states.has(index) ? states.get(index) : (typeof initial === 'function' ? initial() : initial)
      return [value, () => {}]
    },
    useEffect() {},
  }
}

function loadClientBundle({ states, react } = {}) {
  let definition
  const fakeReact = react ?? makeFakeReact(states)
  const primitives = {
    Menu: function Menu() {},
    IconChevronDownOutlineRegular: function IconChevronDownOutlineRegular() {},
  }
  const sandbox = {
    window: { __ModuleLoader__: { load(loaded) { definition = loaded } } },
    require(specifier) {
      if (specifier === 'react') return fakeReact
      if (specifier === '@deepseek-ai/dsh-client-ui-primitives/client') return primitives
      throw new Error('unexpected require: ' + specifier)
    },
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  }
  vm.runInNewContext(SOURCE, sandbox, { filename: CLIENT_PATH.pathname })
  assert.ok(definition, 'client bundle must call __ModuleLoader__.load')
  return { definition, exports: definition.factory(sandbox.require), fakeReact, primitives }
}

function makeFormController(value, { accept = true, revision = 3, writable = true, status = 'ready' } = {}) {
  const state = { status, value, base: {}, user: {}, revision, writable }
  const calls = []
  const listeners = new Set()
  return {
    state, calls,
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    notify: () => { for (const listener of [...listeners]) listener() },
    mutate: async (ops, rev) => {
      calls.push({ ops, revision: rev })
      if (!accept) return false
      state.revision += 1
      return true
    },
  }
}

function mountClient(form = makeFormController(READY_VALUE)) {
  const loaded = loadClientBundle()
  const registered = []
  const dictionaries = []
  const namespaces = []
  const injected = []
  const effectLabels = []
  const ctx = {
    locale: {
      bind: ns => key => key,
      register(ns, dict) { dictionaries.push({ ns, dict }); return () => {} },
    },
    configForms: {
      get(id) { assert.equal(id, ROW_ID); return form },
      whileServed(list, register) { namespaces.push(list); return register(new Set(list)) },
    },
    slots: {
      inject(name, callback) { injected.push(name); return callback() },
      register(options, component) {
        const entry = { options, component }
        registered.push(entry)
        return () => {
          const index = registered.indexOf(entry)
          if (index !== -1) registered.splice(index, 1)
        }
      },
    },
    effect(effect, label) { effectLabels.push(label); return effect() },
  }
  loaded.exports.apply(ctx)
  return { ...loaded, registered, dictionaries, namespaces, injected, effectLabels, form, ctx }
}

function walk(node, visit) {
  if (node === null || node === undefined || typeof node === 'boolean') return
  if (Array.isArray(node)) { for (const child of node) walk(child, visit); return }
  if (typeof node !== 'object') return
  visit(node)
  if (Array.isArray(node.children)) for (const child of node.children) walk(child, visit)
}

function findAll(node, predicate) {
  const out = []
  walk(node, item => { if (predicate(item)) out.push(item) })
  return out
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node.children) return node.children.map(textOf).join('')
  return ''
}

function byClass(node, className) { return findAll(node, item => typeof item.props.className === 'string' && item.props.className.split(/\s+/).includes(className)) }
function byTag(node, tag) { return findAll(node, item => item.type === tag) }
function byId(node, id) { return findAll(node, item => item.props.id === id) }

function renderPage({ form, states = new Map(), translate } = {}) {
  const bundle = loadClientBundle({ states })
  const t = translate ?? (key => bundle.exports.__settings.zh[key] ?? key)
  const vnode = bundle.exports.__settings.RuntimeGatePage({ t, form, showHeader: true })
  return { vnode, bundle, t }
}

test('client: configForms registrations, icon slot, locales and dependency list follow DSH 0.3/0.4', () => {
  const { definition, exports, registered, dictionaries, namespaces, injected, effectLabels, form } = mountClient()
  assert.equal(definition.id, PACKAGE_NAME)
  assert.equal(typeof exports.apply, 'function')
  assert.deepEqual(plain(exports.inject), ['slots', 'locale', 'configForms'])
  assert.deepEqual(plain(namespaces), [[ROW_ID]])
  assert.deepEqual(injected.sort(), ['plugins.bundle.config', 'settings.section', 'settings.section.icon'])
  assert.equal(registered.length, 3)
  assert.equal(registered.some(entry => entry.options.name === 'plugins.item'), false)
  assert.equal(registered.some(entry => entry.options.name === 'settings.plugins.tab'), false)
  assert.equal(registered.some(entry => entry.options.name === 'plugins.row.config'), false)
  assert.equal(registered.some(entry => entry.options.name === 'plugins.bundle.settings'), false)
  assert.ok(effectLabels.some(label => label.includes('dictionaries')))
  assert.ok(effectLabels.some(label => label.includes('settings surfaces')))

  const section = registered.find(entry => entry.options.name === 'settings.section')
  const bundleConfig = registered.find(entry => entry.options.name === 'plugins.bundle.config')
  const icon = registered.find(entry => entry.options.name === 'settings.section.icon')
  assert.equal(section.options.id, ROW_ID)
  assert.equal(section.options.order, 90)
  assert.equal(Object.hasOwn(section.options, 'locale'), false)
  assert.equal(section.options.label(), 'label')
  assert.ok(bundleConfig, 'plugins.bundle.config must be registered')
  assert.equal(bundleConfig.options.key, PACKAGE_NAME)
  assert.equal(bundleConfig.options.locale, NS)
  assert.equal(Object.hasOwn(bundleConfig.options, 'id'), false)
  assert.equal(Object.hasOwn(bundleConfig.options, 'order'), false)
  assert.equal(Object.hasOwn(bundleConfig.options, 'label'), false)
  assert.equal(icon.options.id, ROW_ID)

  const sectionView = section.component({ id: ROW_ID, close() {} })
  assert.equal(sectionView.type, exports.__settings.SettingsSection)
  assert.equal(sectionView.props.form, form)
  const bundleView = bundleConfig.component({ view: 'page' })
  assert.equal(bundleView.type, exports.__settings.BundleConfigPage)
  assert.equal(bundleView.props.view, 'page')
  assert.equal(bundleView.props.form, form)
  const bundlePage = bundleView.type(bundleView.props)
  assert.equal(bundlePage.type, exports.__settings.RuntimeGatePage)
  assert.equal(bundlePage.props.showHeader, false)

  const iconView = icon.component({ size: 20, active: false })
  assert.equal(iconView.type, 'span')
  assert.equal(iconView.props['aria-hidden'], 'true')
  assert.equal(iconView.props.style.width, 20)
  assert.equal(iconView.props.style.height, 20)
  assert.equal(iconView.props.style.opacity, 0.72)
  assert.equal(iconView.props.dangerouslySetInnerHTML.__html, exports.__settings.SECTION_ICON)
  assert.equal(icon.component({ size: 20, active: true }).props.style.opacity, 1)

  assert.equal(dictionaries.length, 1)
  assert.equal(dictionaries[0].ns, NS)
  const zh = plain(dictionaries[0].dict.zh)
  const en = plain(dictionaries[0].dict.en)
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), 'zh/en dictionaries must stay key-identical')
  for (const key of ['title', 'badge', 'summary', 'footer', 'apiUnavailable', 'readOnly', 'retry', 'invalidRuntimePath', 'lastRunCancelled']) {
    assert.equal(typeof zh[key], 'string', 'zh missing ' + key)
    assert.equal(typeof en[key], 'string', 'en missing ' + key)
  }
})

test('client: the DSH Settings entry is hidden by default and follows showInSettings live', () => {
  const form = makeFormController({ ...READY_VALUE, showInSettings: false })
  const { registered } = mountClient(form)
  assert.equal(registered.length, 1)
  assert.equal(registered[0].options.name, 'plugins.bundle.config')
  assert.equal(registered.some(entry => entry.options.name === 'settings.section'), false)

  form.state.value = { ...READY_VALUE, showInSettings: true }
  form.notify()
  assert.ok(registered.some(entry => entry.options.name === 'settings.section'))
  assert.ok(registered.some(entry => entry.options.name === 'settings.section.icon'))

  form.state.value = { ...READY_VALUE, showInSettings: false }
  form.notify()
  assert.equal(registered.some(entry => entry.options.name === 'settings.section'), false)
  assert.ok(registered.some(entry => entry.options.name === 'plugins.bundle.config'))
})

test('client: apply without configForms registers dictionaries only and never slots', () => {
  const loaded = loadClientBundle()
  const dictionaries = []
  const registered = []
  loaded.exports.apply({
    locale: { bind: () => key => key, register(ns, dict) { dictionaries.push({ ns, dict }); return () => {} } },
    slots: { inject(name, callback) { registered.push({ name, callback }); return () => {} }, register() { registered.push('registered'); return () => {} } },
    effect(fn) { return fn() },
  })
  assert.equal(dictionaries.length, 1)
  assert.equal(registered.length, 0)
})

test('client: config helpers validate drafts and issue configForms set/unset ops with revisions', async () => {
  const { exports } = loadClientBundle()
  const s = exports.__settings
  assert.deepEqual(plain(s.DEFAULT), { enabled: true, showInSettings: false, maxAgeDays: 7, autoVerify: 'off', runtimePath: '', keepHistory: 50 })
  assert.deepEqual(plain(s.canonicalConfig({})), plain(s.DEFAULT))
  assert.deepEqual(plain(s.canonicalConfig({ enabled: false, showInSettings: true, maxAgeDays: 99, autoVerify: 'on-stale', runtimePath: '  C:\\dsh  ', keepHistory: 9 })), { enabled: false, showInSettings: true, maxAgeDays: 99, autoVerify: 'on-stale', runtimePath: 'C:\\dsh', keepHistory: 9 })
  assert.deepEqual(plain(s.canonicalConfig({ maxAgeDays: 0, autoVerify: 'bogus', keepHistory: 999 })), plain(s.DEFAULT))
  assert.deepEqual(plain(s.toDraft(READY_VALUE)), { enabled: false, showInSettings: true, maxAgeDays: '14', autoVerify: 'on-stale', runtimePath: 'D:\\dsh', keepHistory: '120' })

  const valid = s.validateDraft(s.toDraft(READY_VALUE))
  assert.equal(valid.ok, true)
  assert.deepEqual(plain(valid.errors), {})
  assert.equal(valid.values.enabled, false)
  assert.equal(valid.values.maxAgeDays, 14)
  for (const patch of [
    { maxAgeDays: '0' }, { maxAgeDays: '366' }, { maxAgeDays: '1.5' }, { maxAgeDays: 'abc' }, { maxAgeDays: '' },
    { keepHistory: '0' }, { keepHistory: '501' }, { keepHistory: '2.5' },
    { runtimePath: 'x'.repeat(2049) }, { runtimePath: 'bad\u0000path' },
    { autoVerify: 'always' }, { enabled: 'yes' }, { showInSettings: 'yes' },
  ]) {
    const draft = { ...s.toDraft(READY_VALUE), ...patch }
    assert.equal(s.validateDraft(draft).ok, false, JSON.stringify(patch))
  }
  assert.equal(s.fieldError(key => key, 'maxAgeDays', { ...s.toDraft(READY_VALUE), maxAgeDays: '0' }).includes('{field}'), false)
  assert.equal(s.fieldError(key => key, 'enabled', s.toDraft(READY_VALUE)), null)

  const draft = { enabled: true, showInSettings: true, maxAgeDays: '30', autoVerify: 'off', runtimePath: ' E:\\gate ', keepHistory: '75' }
  const ops = s.diffOps(draft, { enabled: false, showInSettings: true, maxAgeDays: 7, autoVerify: 'on-stale', runtimePath: 'D:\\dsh', keepHistory: 50 })
  assert.equal(ops.length, 5)
  assert.deepEqual(plain(ops[1]), { op: 'set', path: ['maxAgeDays'], value: 30 })
  assert.deepEqual(plain(ops[3]), { op: 'set', path: ['runtimePath'], value: 'E:\\gate' })
  assert.equal(s.countChanges(s.toDraft(READY_VALUE), READY_VALUE), 0)
  assert.equal(s.countChanges(draft, READY_VALUE), 5)
  assert.equal(s.unsetOps().length, 6)
  assert.ok(s.unsetOps().every(op => op.op === 'unset' && op.path.length === 1))

  const pristine = s.toDraft(READY_VALUE)
  const cleanDraft = { ...pristine, keepHistory: '60' }
  const cleanEdit = { draft: cleanDraft, base: cleanDraft }
  const refreshed = { ...pristine, keepHistory: '60' }
  assert.deepEqual(plain(s.adoptDraft(cleanEdit, refreshed).draft), plain(refreshed))
  const dirtyEdit = { draft: { ...pristine, enabled: true }, base: pristine }
  const merged = s.adoptDraft(dirtyEdit, { ...pristine, keepHistory: '60' })
  assert.equal(merged.draft.enabled, true, 'user-edited fields survive a refreshed snapshot')
  assert.equal(merged.draft.keepHistory, '60', 'untouched fields adopt the refreshed snapshot')
  assert.equal(merged.base.keepHistory, '60')
  assert.equal(s.diffOps(merged.draft, { ...READY_VALUE, keepHistory: 60 }).length, 1, 'a conflict retry only submits the field the user edited')
  assert.equal(s.sameDraft(pristine, s.toDraft(READY_VALUE)), true)
  assert.equal(s.shouldReseedDraft(pristine, READY_VALUE, false), true)
  assert.equal(s.shouldReseedDraft(draft, READY_VALUE, false), false)
  assert.equal(s.shouldReseedDraft(draft, READY_VALUE, true), true)

  const form = makeFormController(READY_VALUE)
  const invalid = await s.saveDraft(form, { ...pristine, maxAgeDays: '0' }, READY_VALUE, 3)
  assert.equal(invalid.kind, 'invalid')
  assert.equal(form.calls.length, 0)
  const unchanged = await s.saveDraft(form, pristine, READY_VALUE, 3)
  assert.equal(unchanged.kind, 'noChanges')
  assert.equal(form.calls.length, 0)
  const saved = await s.saveDraft(form, draft, READY_VALUE, 3)
  assert.equal(saved.kind, 'saved')
  assert.equal(form.calls.length, 1)
  assert.equal(form.calls[0].revision, 3)
  assert.equal(form.calls[0].ops.length, 5)
  const conflictForm = makeFormController(READY_VALUE, { accept: false })
  assert.equal((await s.saveDraft(conflictForm, draft, READY_VALUE, 3)).kind, 'conflict')
  assert.equal(conflictForm.calls.length, 1)
  const resetForm = makeFormController(READY_VALUE)
  assert.equal((await s.resetToDefaults(resetForm)).kind, 'saved')
  assert.equal(resetForm.calls[0].revision, 3)
  assert.deepEqual(plain(resetForm.calls[0].ops), plain(s.unsetOps()))
})

test('client: SelectControl uses the shared DSH Menu and chevron primitive, never a native select', () => {
  const { exports, primitives } = loadClientBundle()
  const changed = []
  const vnode = exports.__settings.SelectControl({
    id: 'runtime-gate-autoVerify', value: 'off', disabled: false, onChange: next => changed.push(next),
    ariaInvalid: undefined, ariaDescribedby: 'runtime-gate-autoVerify-hint',
    options: [{ id: 'off', label: '关闭（推荐）' }, { id: 'on-stale', label: '仅重验' }],
  })
  assert.equal(vnode.type, primitives.Menu)
  assert.equal(vnode.props.portal, true)
  assert.equal(vnode.props.align, 'end')
  assert.equal(vnode.props.selectedId, 'off')
  assert.equal(vnode.props.items.length, 2)
  const anchor = vnode.props.anchor
  assert.equal(anchor.type, 'button')
  assert.equal(anchor.props.id, 'runtime-gate-autoVerify')
  assert.equal(anchor.props.className, 'rg-select')
  assert.equal(anchor.props['aria-haspopup'], 'menu')
  assert.equal(anchor.props['aria-expanded'], 'false')
  assert.equal(anchor.props['aria-describedby'], 'runtime-gate-autoVerify-hint')
  assert.equal(anchor.children[0].children[0], '关闭（推荐）')
  assert.equal(anchor.children[1].type, primitives.IconChevronDownOutlineRegular)
  vnode.props.onSelect('off')
  assert.deepEqual(changed, [])
  vnode.props.onSelect('on-stale')
  assert.deepEqual(changed, ['on-stale'])
})

test('client: settings page renders family hero, token CSS, config rows, Menu select, footer and toast', () => {
  const form = makeFormController(READY_VALUE)
  const states = new Map([[4, plain(BOARD)]])
  const { vnode, bundle, t } = renderPage({ form, states })
  const s = bundle.exports.__settings
  const zh = s.zh
  assert.equal(s.toDraft(s.canonicalConfig(READY_VALUE)).enabled, false)
  assert.equal(byTag(vnode, 'h2').length, 1)
  assert.equal(byTag(vnode, 'h1').length, 0)
  assert.equal(byClass(vnode, 'rg-title')[0].props.className, 'rg-title')
  assert.equal(textOf(byClass(vnode, 'rg-badge')[0]), zh.badge)
  const pageText = textOf(vnode)
  for (const value of [zh.title, zh.subtitle, zh.badge, zh.summaryTitle, zh.configTitle, zh.fieldEnabled, zh.fieldShowInSettings, zh.fieldAutoVerify, zh.fieldRuntimePath, zh.fieldKeepHistory, zh.pluginsTitle, zh.unofficial, zh.footerNote]) {
    assert.ok(pageText.includes(value), 'page text missing ' + value)
  }
  assert.equal(byTag(vnode, 'select').length, 0, 'native select is forbidden')
  assert.equal(findAll(vnode, item => item.type === s.SelectControl).length, 1)
  assert.equal(byId(vnode, 'runtime-gate-enabled')[0].type, 'input')
  assert.equal(byId(vnode, 'runtime-gate-enabled')[0].props.type, 'checkbox')
  assert.equal(byId(vnode, 'runtime-gate-enabled')[0].props.className, 'rg-check')
  assert.equal(byId(vnode, 'runtime-gate-enabled')[0].props.checked, false)
  assert.equal(byId(vnode, 'runtime-gate-showInSettings')[0].props.checked, true)
  assert.equal(byId(vnode, 'runtime-gate-maxAgeDays')[0].props.value, '14')
  assert.equal(byId(vnode, 'runtime-gate-runtimePath')[0].props.value, 'D:\\dsh')
  assert.equal(byId(vnode, 'runtime-gate-keepHistory')[0].props.value, '120')
  assert.equal(byId(vnode, 'runtime-gate-enabled-hint')[0].props.role, 'tooltip')
  assert.equal(byId(vnode, 'runtime-gate-enabled-hint')[0].props.className, 'rg-tip')
  assert.equal(findAll(vnode, item => item.type === 'button' && item.props['aria-label'] === zh.fieldEnabled).length, 1)

  const footer = byClass(vnode, 'rg-footer-card')[0]
  const toolbar = byClass(footer, 'rg-toolbar')[0]
  const buttons = toolbar.children.filter(child => child && child.type === 'button')
  assert.deepEqual(buttons.map(button => textOf(button)), [zh.save, zh.discard, zh.reset])
  assert.equal(buttons[0].props.className, 'rg-button rg-button--primary')
  assert.equal(buttons[0].props.disabled, true, 'clean draft cannot save')
  assert.equal(buttons[1].props.disabled, true)
  assert.equal(buttons[2].props.disabled, false, 'restore defaults is available even when clean')
  assert.equal(findAll(vnode, item => item.type === 'input' && item.props.type === 'number' && item.props.id === 'runtime-gate-autoVerify').length, 0)
  assert.equal(findAll(vnode, item => item.props.role === 'tooltip').length, 6, 'one hint bubble per config row with hint')
  assert.equal(s.FIELDS.find(field => field.key === 'autoVerify').wide, undefined, 'single-line select stays in the inline control column')
  assert.equal(s.FIELDS.find(field => field.key === 'runtimePath').wide, undefined, 'runtime path stays in the inline control column')
  const autoVerifyRow = byClass(vnode, 'rg-row').find(row => findAll(row, item => item.type === s.SelectControl).length === 1)
  assert.equal(autoVerifyRow.props.className, 'rg-row')
  assert.equal(byClass(autoVerifyRow, 'rg-control')[0].children.length, 1)
  assert.equal(autoVerifyRow.children[1].children[0].props.className, 'rg-control')
  const runtimePathRow = byClass(vnode, 'rg-row').find(row => byId(row, 'runtime-gate-runtimePath').length === 1)
  assert.equal(runtimePathRow.props.className, 'rg-row')
  assert.equal(runtimePathRow.children[1].children[0].props.className, 'rg-control')

  const stats = findAll(vnode, item => item.type === s.StatCard).map(item => plain(item.props))
  assert.equal(stats.length, 7)
  assert.deepEqual(stats[0], { label: zh.countVerified, value: 1, tone: 'ok' })
  assert.equal(stats.find(item => item.label === zh.countStale).value, 1)
  const rows = findAll(vnode, item => item.type === s.PluginRow)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].props.row.name, '@scope/bundle')
  assert.equal(byTag(vnode, 'th').length, 4)
  assert.equal(byClass(vnode, 'rg-table-wrap').length, 1)
  assert.ok(pageText.includes('0.3.0-rc.4'))

  const css = s.CSS
  for (const token of [
    '--dsw-alias-label-primary', '--dsw-alias-label-secondary', '--dsw-alias-settings-card-stroke', '--dsw-alias-settings-card-fill',
    '--dsw-alias-bg-module-platform', '--dsw-alias-bg-overlay', '--dsw-alias-border-l1', '--dsw-alias-border-l2', '--dsw-alias-border-l3', '--dsw-alias-border-l4',
    '--dsw-alias-state-success-primary', '--dsw-alias-state-business-primary', '--dsw-alias-state-error-primary', '--dsw-alias-state-warn-primary', '--dsw-alias-state-idle-primary',
    '--dsw-radius-xl', '--dsw-radius-md',
  ]) assert.ok(css.includes(token), 'CSS missing token ' + token)
  assert.ok(css.includes('max-width: 1080px'))
  assert.ok(css.includes('.rg-badge'))
  assert.ok(css.includes('.rg-tip { position: fixed;'))
  assert.ok(/rg-toast \{[^}]*position: fixed[^}]*background: var\(--dsw-alias-bg-overlay/.test(css), 'toast is fixed with overlay background')
  assert.ok(css.includes('.rg-check { width: 34px; height: 18px;'))
  assert.ok(css.includes('.rg-select {') && css.includes('background: var(--dsw-alias-bg-module-platform'))
  assert.equal(/rgba\((34|22|217|185),\s*(197|163|83|119),/.test(css), false, 'no hard-coded state tint backgrounds')
  assert.equal(SOURCE.includes('save-config'), false)
  assert.equal(SOURCE.includes('reset-config'), false)

  const toastStates = new Map([[4, plain(BOARD)], [8, { kind: 'success', text: zh.saved }]])
  const toastPage = renderPage({ form: makeFormController(READY_VALUE), states: toastStates })
  const toast = byClass(toastPage.vnode, 'rg-toast')[0]
  assert.equal(toast.props.className, 'rg-toast rg-toast--success')
  assert.equal(toast.props.role, 'status')
  assert.equal(textOf(toast), zh.saved)
})

test('client: validation errors show only after an attempted save and keep the dirty draft editable', () => {
  const form = makeFormController(READY_VALUE)
  const pristine = { enabled: false, showInSettings: true, maxAgeDays: '14', autoVerify: 'on-stale', runtimePath: 'D:\\dsh', keepHistory: '120' }
  const draft = { ...pristine, maxAgeDays: '0' }
  const states = new Map([[1, { draft, base: pristine }], [2, true]])
  const { vnode, bundle } = renderPage({ form, states })
  const s = bundle.exports.__settings
  const zh = s.zh
  const input = byId(vnode, 'runtime-gate-maxAgeDays')[0]
  assert.equal(input.props['aria-invalid'], 'true')
  assert.equal(input.props['aria-describedby'], 'runtime-gate-maxAgeDays-hint runtime-gate-maxAgeDays-error')
  const expected = zh.invalidNumber.replace('{field}', zh.fieldMaxAgeDays).replace('{min}', '1').replace('{max}', '365')
  const error = byId(vnode, 'runtime-gate-maxAgeDays-error')[0]
  assert.equal(textOf(error), expected)
  assert.equal(error.props.role, 'alert')
  const footer = byClass(vnode, 'rg-footer-card')[0]
  const buttons = byClass(footer, 'rg-toolbar')[0].children.filter(child => child && child.type === 'button')
  assert.equal(buttons[0].props.disabled, false, 'an invalid dirty draft can still be submitted to show errors')
  assert.equal(textOf(byClass(footer, 'rg-pill')[0]), zh.unsaved.replace('{count}', '1'))
  assert.ok(byClass(footer, 'rg-footer-card').length === 1)

  const cleanStates = new Map([[2, true]])
  const clean = renderPage({ form: makeFormController(READY_VALUE), states: cleanStates })
  assert.equal(byId(clean.vnode, 'runtime-gate-maxAgeDays')[0].props['aria-invalid'], undefined)
  assert.equal(findAll(clean.vnode, item => item.props.role === 'alert').length, 0)

  const pathological = { ...pristine, maxAgeDays: '1', runtimePath: 'x'.repeat(2049) }
  const longPath = renderPage({ form: makeFormController(READY_VALUE), states: new Map([[1, { draft: pathological, base: pristine }], [2, true]]) })
  assert.equal(textOf(byId(longPath.vnode, 'runtime-gate-runtimePath-error')[0]), bundle.exports.__settings.zh.invalidRuntimePath.replace('{field}', bundle.exports.__settings.zh.fieldRuntimePath).replace('{max}', '2048'))
})

test('client: read-only, loading, unavailable and API-down states keep configuration visible', () => {
  const readOnly = renderPage({ form: makeFormController(READY_VALUE, { writable: false }), states: new Map([[4, plain(BOARD)]]) })
  const zh = readOnly.bundle.exports.__settings.zh
  assert.ok(textOf(readOnly.vnode).includes(zh.readOnly))
  assert.equal(byId(readOnly.vnode, 'runtime-gate-enabled')[0].props.disabled, true)
  const roButtons = byClass(byClass(readOnly.vnode, 'rg-footer-card')[0], 'rg-toolbar')[0].children.filter(child => child && child.type === 'button')
  assert.ok(roButtons.every(button => button.props.disabled === true))

  const loading = renderPage({ form: makeFormController(undefined, { status: 'loading' }) })
  assert.ok(textOf(loading.vnode).includes(zh.loading))
  assert.equal(byId(loading.vnode, 'runtime-gate-enabled').length, 0)
  assert.equal(byClass(loading.vnode, 'rg-footer-card').length, 0)

  let reloaded = 0
  const unavailable = renderPage({ form: makeFormController(undefined), states: new Map([[5, { invalidResponse: true }]]) })
  assert.ok(textOf(unavailable.vnode).includes(zh.unavailable))
  const unavailableBundle = loadClientBundle()
  const tUnavailable = key => unavailableBundle.exports.__settings.zh[key] ?? key
  const unavailableVnode = unavailableBundle.exports.__settings.RuntimeGatePage({ t: tUnavailable, form: makeFormController(undefined), reload: () => { reloaded += 1 }, showHeader: true, states: new Map() })
  const retryButtons = findAll(unavailableVnode, item => item.type === 'button' && textOf(item) === zh.retry)
  assert.equal(retryButtons.length, 1)
  retryButtons[0].props.onClick()
  assert.equal(reloaded, 1)

  const apiDown = renderPage({ form: makeFormController(READY_VALUE), states: new Map([[5, { invalidResponse: true }]]) })
  const textDown = textOf(apiDown.vnode)
  assert.ok(textDown.includes(zh.apiUnavailable), 'API-down board explains the deployment boundary')
  assert.equal(byId(apiDown.vnode, 'runtime-gate-enabled').length, 1, 'configuration remains editable when the status API is unavailable')
  assert.equal(findAll(apiDown.vnode, item => item.type === 'button' && textOf(item) === zh.refresh).length, 1)
})

test('client: board renders running cancel, cancelled last run and row actions', () => {
  const runningBoard = { ...BOARD, running: { name: 'plain-plugin', startedAt: '2026-12-22T11:00:00.000Z', reportDir: 'C:\\reports\\run' } }
  const running = renderPage({ form: makeFormController(READY_VALUE), states: new Map([[4, runningBoard]]) })
  const zh = running.bundle.exports.__settings.zh
  assert.ok(textOf(running.vnode).includes(zh.runningTitle.replace('{name}', 'plain-plugin')))
  assert.ok(textOf(running.vnode).includes(zh.runningHint))
  assert.equal(findAll(running.vnode, item => item.type === 'button' && textOf(item) === zh.cancel).length, 1)
  assert.equal(byClass(running.vnode, 'rg-running').length, 1)

  const cancelled = renderPage({ form: makeFormController(READY_VALUE), states: new Map([[4, { ...BOARD, lastRun: { name: 'plain-plugin', ok: false, cancelled: true, message: 'verification cancelled' } }]]) })
  assert.ok(textOf(cancelled.vnode).includes(zh.lastRunCancelled))
  assert.equal(byClass(cancelled.vnode, 'rg-result--error').length, 1)

  const loaded = running.bundle
  const t = key => loaded.exports.__settings.zh[key] ?? key
  const rows = findAll(running.vnode, item => item.type === loaded.exports.__settings.PluginRow).map(item => item.props)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].running.name, 'plain-plugin')
  assert.equal(rows[0].busy, false)
  const runningRowVnode = loaded.exports.__settings.PluginRow({ ...rows[1], t })
  const runningButtons = byTag(runningRowVnode, 'button')
  assert.equal(textOf(runningButtons[0]), zh.verifying)
  assert.equal(runningButtons[0].props.disabled, true)
  assert.equal(textOf(runningButtons[1]), zh.copyCommand)
  const idleRowVnode = loaded.exports.__settings.PluginRow({ ...rows[0], running: null, busy: false, t })
  const idleButtons = byTag(idleRowVnode, 'button')
  assert.equal(textOf(idleButtons[0]), zh.verify)
  assert.equal(idleButtons[0].props.disabled, false)
  const unavailableRow = loaded.exports.__settings.PluginRow({ ...rows[0], running: null, busy: false, t, row: { ...rows[0].row, availableForVerify: false } })
  assert.equal(byTag(unavailableRow, 'button')[0].props.disabled, true)
  assert.ok(textOf(unavailableRow).includes(zh.notAvailable))
  assert.equal(byTag(unavailableRow, 'button')[0].props.title, zh.notAvailable)

  const staleRow = loaded.exports.__settings.PluginRow({ ...rows[1], running: null, busy: false, t, row: { ...rows[1].row, status: 'inconclusive', reasons: ['dsh-version-changed', 'verified-failed'] } })
  assert.ok(textOf(staleRow).includes(zh.state_inconclusive))
  assert.ok(textOf(staleRow).includes(zh.reason_dsh))
  assert.ok(textOf(staleRow).includes('verified-failed'))
})

test('client: settings-section shows the hero while the bundle settings page renders without a duplicate header', () => {
  const form = makeFormController(READY_VALUE)
  const loaded = loadClientBundle()
  const s = loaded.exports.__settings
  const section = s.SettingsSection({ t: key => key, form })
  assert.equal(section.type, s.RuntimeGatePage)
  assert.equal(section.props.showHeader, true)
  const bundlePage = s.BundleConfigPage({ t: key => key, form, view: 'page' })
  assert.equal(bundlePage.type, s.RuntimeGatePage)
  assert.equal(bundlePage.props.showHeader, false)
  assert.equal(bundlePage.props.view, 'page')
  assert.equal(s.RowConfigPage, undefined, 'the row config page must be gone')

  const bundle = loadClientBundle()
  const t = key => bundle.exports.__settings.zh[key] ?? key
  const zh = bundle.exports.__settings.zh
  const noHeader = bundle.exports.__settings.RuntimeGatePage({ t, form, showHeader: false, view: 'summary' })
  assert.equal(byTag(noHeader, 'header').length, 0)
  assert.equal(byTag(noHeader, 'h2').length, 0)
  assert.equal(byId(noHeader, 'runtime-gate-enabled').length, 1)
  assert.equal(byClass(noHeader, 'rg-footer-card').length, 1)
  assert.ok(textOf(noHeader).includes(zh.configTitle))
  assert.equal(textOf(noHeader) === zh.summary, false, 'no row summary view is rendered')

  const hero = bundle.exports.__settings.RuntimeGatePage({ t, form, showHeader: true })
  assert.equal(byTag(hero, 'header').length, 1)
  assert.equal(byTag(hero, 'h2').length, 1)
  assert.equal(byClass(hero, 'rg-title').length, 1)
})

test('client: icon, hash/evidence helpers, error messages and tooltip viewport clamping', () => {
  const { exports } = loadClientBundle()
  const s = exports.__settings
  const zh = s.zh
  const t = key => zh[key] ?? key
  assert.ok(s.SECTION_ICON.includes('viewBox="0 0 16 16"'))
  assert.ok(s.SECTION_ICON.includes('stroke="currentColor"'))
  assert.ok(s.SECTION_ICON.includes('vector-effect="non-scaling-stroke"'))
  assert.equal(s.SECTION_ICON.includes('<linearGradient'), false)

  assert.equal(s.shortHash('sha256:abcdef0123456789'), 'abcdef012345…')
  assert.equal(s.shortHash('sha512-abcdefghijklmnop'), 'abcdefghijkl…')
  assert.equal(s.shortHash(''), '—')
  assert.equal(s.statusMeta('verified-scenarios').key, 'state_verified')
  assert.equal(s.statusMeta('verified-scenarios').tone, 'ok')
  assert.deepEqual(plain(s.statusMeta('mystery')), { tone: 'neutral', key: 'state_unverified' })
  assert.equal(s.reasonLabel(t, 'dsh-version-changed'), zh.reason_dsh)
  assert.equal(s.reasonLabel(t, 'custom-reason'), 'custom-reason')
  assert.equal(s.kindLabels(t, ['bundle', 'client']), zh.kindBundle + ' + ' + zh.kindClient)
  assert.equal(s.kindLabels(t, []), zh.kindPlain)
  assert.ok(s.cliCommand({ packageDir: 'C:\\my plugins\\gate' }).includes('"C:\\my plugins\\gate"'))
  assert.ok(s.cliCommand({}).includes('<plugin-dir>'))
  assert.equal(s.evidenceText(t, null), zh.noEvidence)
  const evidence = s.evidenceText(t, { dshVersion: '0.3.0-rc.4', platform: 'win32', arch: 'x64', highestLevel: 'L3', startedAt: 'not-a-date' })
  assert.ok(evidence.startsWith('DSH 0.3.0-rc.4 · win32-x64 · L3 ·'))
  assert.equal(s.formatTime(''), '—')
  assert.equal(s.formatTime('not-a-date'), 'not-a-date')
  assert.equal(s.errorMessage(t, { invalidResponse: true }), zh.apiUnavailable)
  assert.equal(s.errorMessage(t, { payload: { error: 'boom' } }), zh.loadFailed + 'boom')
  assert.equal(s.actionError({ payload: { error: 'denied' } }), 'denied')
  assert.equal(s.actionError({ message: 'failed' }), 'failed')

  const above = s.tipPlacement({ left: 400, top: 200, bottom: 214, width: 18 }, { width: 120, height: 40 }, { width: 800, height: 600 })
  assert.deepEqual(plain(above), { left: 349, top: 150, placement: 'above', arrow: 60 })
  const below = s.tipPlacement({ left: 4, top: 4, bottom: 18, width: 18 }, { width: 120, height: 40 }, { width: 800, height: 600 })
  assert.deepEqual(plain(below), { left: 8, top: 28, placement: 'below', arrow: 14 })
  const rightClamped = s.tipPlacement({ left: 750, top: 100, bottom: 114, width: 18 }, { width: 200, height: 40 }, { width: 300, height: 200 })
  assert.deepEqual(plain(rightClamped), { left: 92, top: 50, placement: 'above', arrow: 186 })
  assert.ok(rightClamped.left >= 8 && rightClamped.left + 200 <= 300 - 8)
  const narrow = s.tipPlacement({ left: 10, top: 150, bottom: 164, width: 18 }, { width: 600, height: 40 }, { width: 160, height: 200 })
  assert.ok(narrow.left >= 8 && narrow.left + Math.min(600, 144) <= 160 - 8)
  assert.ok(narrow.top >= 8)
})

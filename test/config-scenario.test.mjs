import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AUTO_VERIFY_MODES, CONFIG_FIELDS, DEFAULTS, currentConfigValue, findConfigConflicts, liveConfigValues, normalizeConfig, normalizeConfigPatch } from '../lib/config.mjs'
import { SCENARIO_CONFIG_FILENAME, ScenarioConfigError, findScenarioConfig, normalizeScenarioConfig, readScenarioConfig } from '../lib/scenario.mjs'

test('config: defaults and volatile refs normalize safely', () => {
  assert.deepEqual(liveConfigValues(normalizeConfig({})), { enabled: true, showInSettings: false, maxAgeDays: 7, autoVerify: 'off', runtimePath: '', keepHistory: 50 })
  const ref = { get: () => ({ enabled: false, maxAgeDays: 30, autoVerify: 'on-stale', runtimePath: '  D:\\dsh  ', keepHistory: 12 }) }
  assert.deepEqual(currentConfigValue(ref), ref.get())
  const normalized = normalizeConfig(ref)
  assert.equal(normalized.enabled, false)
  assert.equal(normalized.maxAgeDays, 30)
  assert.equal(normalized.autoVerify, 'on-stale')
  assert.equal(normalized.runtimePath, 'D:\\dsh')
  assert.equal(normalized.keepHistory, 12)
  assert.deepEqual(normalized.warnings, [])
  assert.deepEqual(AUTO_VERIFY_MODES, ['off', 'on-stale'])
  assert.equal(CONFIG_FIELDS.length, 6)
})

test('config: malformed legacy values fall back to defaults with warnings', () => {
  const normalized = normalizeConfig({ enabled: 'yes', maxAgeDays: 0, autoVerify: 'always', runtimePath: 'x\u0000y', keepHistory: 999 })
  assert.deepEqual(liveConfigValues(normalized), DEFAULTS)
  assert.equal(normalized.warnings.length, 5)
  assert.equal(normalizeConfig(null).enabled, true)
})

test('config: patch validation and conflict detection', () => {
  const live = normalizeConfig({ enabled: false, maxAgeDays: 14, autoVerify: 'on-stale', runtimePath: '', keepHistory: 20 })
  const ok = normalizeConfigPatch({ enabled: true, maxAgeDays: '21', autoVerify: 'on-stale', runtimePath: ' /opt/dsh ', keepHistory: 30 })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.patch, { enabled: true, maxAgeDays: 21, autoVerify: 'on-stale', runtimePath: '/opt/dsh', keepHistory: 30 })
  assert.equal(normalizeConfigPatch({ maxAgeDays: 0 }).ok, false)
  assert.equal(normalizeConfigPatch({ maxAgeDays: 1.5 }).ok, false)
  assert.equal(normalizeConfigPatch({ enabled: 'true' }).ok, false)
  assert.equal(normalizeConfigPatch({ autoVerify: 'always' }).ok, false)
  assert.equal(normalizeConfigPatch({ runtimePath: 'a\u0000b' }).ok, false)
  assert.equal(normalizeConfigPatch({ unknown: 1 }).ok, false)
  assert.equal(normalizeConfigPatch(null).ok, false)
  assert.deepEqual(findConfigConflicts(live, liveConfigValues(live)), [])
  const conflicts = findConfigConflicts(live, { ...liveConfigValues(live), maxAgeDays: 7, enabled: true })
  assert.deepEqual(conflicts.map(item => item.key).sort(), ['enabled', 'maxAgeDays'])
  assert.deepEqual(findConfigConflicts(live, undefined), [])
})

test('scenario: validates tool/text scripts and expectations', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-scenario-'))
  try {
    fs.writeFileSync(path.join(dir, 'extra.yml'), '- insert: []\n')
    const normalized = normalizeScenarioConfig({
      schemaVersion: 1,
      timeoutSec: 45,
      profilePatch: 'extra.yml',
      activationWorkspaceChanges: [' .gitignore ', 'tmp'],
      scenarios: [{
        name: ' hello ', 
        prompt: ' Call hello ', 
        llm: [{ tool: 'hello', input: { name: 'Ada' } }, { text: 'Done.' }],
        expect: { toolsAvailable: ['hello'], toolCalls: ['hello', { name: 'hello', status: 'error', input: { name: 'Bad' } }], toolResultContains: 'Hello', systemPromptContains: ['gate'], workspaceChanges: ['out/*.txt'], finalTextContains: 'Done.', exitCode: 0 },
      }],
    }, { baseDir: dir })
    assert.equal(normalized.timeoutSec, 45)
    assert.equal(normalized.profilePatch, path.join(dir, 'extra.yml'))
    assert.deepEqual(normalized.activationWorkspaceChanges, ['.gitignore', 'tmp'])
    assert.equal(normalized.scenarios[0].name, 'hello')
    assert.equal(normalized.scenarios[0].prompt, 'Call hello')
    assert.deepEqual(normalized.scenarios[0].llm[0], { kind: 'tool', tool: 'hello', input: { name: 'Ada' } })
    assert.deepEqual(normalized.scenarios[0].expect.toolCalls, [
      { name: 'hello', status: 'ok', input: undefined },
      { name: 'hello', status: 'error', input: { name: 'Bad' } },
    ])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('scenario: rejects malformed documents with ScenarioConfigError', () => {
  const base = { schemaVersion: 1, scenarios: [{ name: 's', prompt: 'p', llm: [{ text: 'ok' }] }] }
  const bad = [
    null,
    { ...base, schemaVersion: 2 },
    { ...base, scenarios: [] },
    { ...base, scenarios: [{ name: 's', prompt: 'p', llm: [] }] },
    { ...base, scenarios: [{ name: 's', prompt: 'p', llm: [{ text: 'x', tool: 'y' }] }] },
    { ...base, scenarios: [{ name: 's', prompt: 'p', llm: [{ text: 'x' }], expect: { exitCode: 300 } }] },
    { ...base, scenarios: [{ name: 'same', prompt: 'a', llm: [{ text: 'x' }] }, { name: 'same', prompt: 'b', llm: [{ text: 'y' }] }] },
    { ...base, profilePatch: 'missing.yml' },
    { ...base, timeoutSec: 0 },
    { ...base, activationWorkspaceChanges: 'tmp' },
    { ...base, activationWorkspaceChanges: [1] },
  ]
  for (const doc of bad) assert.throws(() => normalizeScenarioConfig(doc, { baseDir: process.cwd() }), ScenarioConfigError)
})

test('scenario: readScenarioConfig and findScenarioConfig handle BOM and missing files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-scenario-read-'))
  try {
    const file = path.join(dir, SCENARIO_CONFIG_FILENAME)
    assert.equal(findScenarioConfig(dir), undefined)
    fs.writeFileSync(file, '\uFEFF' + JSON.stringify({ schemaVersion: 1, scenarios: [{ name: 's', prompt: 'p', llm: [{ text: 'ok' }] }] }))
    assert.equal(findScenarioConfig(dir), file)
    const config = readScenarioConfig(file)
    assert.equal(config.scenarios.length, 1)
    assert.equal(config.scenarios[0].expect.exitCode, 0)
    fs.writeFileSync(file, '{broken')
    assert.throws(() => readScenarioConfig(file), /not valid JSON/)
    assert.throws(() => readScenarioConfig(path.join(dir, 'missing.json')), /cannot read/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})


test('scenario: profilePatch rejects absolute, traversal, directory and symlink escapes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-gate-patch-path-'))
  try {
    const plugin = path.join(root, 'plugin')
    fs.mkdirSync(path.join(plugin, 'patches'), { recursive: true })
    const outside = path.join(root, 'outside.yml')
    fs.writeFileSync(outside, '- insert: []\n')
    const inside = path.join(plugin, 'patches', 'ok.yml')
    fs.writeFileSync(inside, '- insert: []\n')
    const base = { schemaVersion: 1, scenarios: [{ name: 's', prompt: 'p', llm: [{ text: 'ok' }] }] }
    assert.equal(normalizeScenarioConfig({ ...base, profilePatch: 'patches/ok.yml' }, { baseDir: plugin }).profilePatch, inside)
    for (const bad of [outside, '../outside.yml', 'patches/../../outside.yml', '..\\outside.yml']) {
      assert.throws(() => normalizeScenarioConfig({ ...base, profilePatch: bad }, { baseDir: plugin }), ScenarioConfigError, bad)
    }
    fs.mkdirSync(path.join(plugin, 'directory.yml'))
    assert.throws(() => normalizeScenarioConfig({ ...base, profilePatch: 'directory.yml' }, { baseDir: plugin }), ScenarioConfigError)
    let linked = false
    try {
      fs.symlinkSync(outside, path.join(plugin, 'link.yml'))
      linked = true
    } catch {
      // Creating symlinks may require elevation on Windows; the lexical and
      // realpath containment checks are still exercised by the cases above.
    }
    if (linked) {
      assert.throws(() => normalizeScenarioConfig({ ...base, profilePatch: 'link.yml' }, { baseDir: plugin }), ScenarioConfigError)
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

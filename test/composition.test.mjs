import test from 'node:test'
import assert from 'node:assert/strict'
import { auditComposition, parsePatchText, readPatchFiles, safePackagePath } from '../lib/composition.mjs'

function entry(file, text) { return { path: 'package/' + file, data: Buffer.from(text, 'utf8') } }

test('composition: parses insert, update and remove rows in documented block patches', () => {
  const parsed = parsePatchText([
    '# comment',
    '- insert:',
    '    - id: alpha',
    '      name: demo',
    "    - id: 'beta'",
    '      config:',
    '        nested: 1',
    '- update:',
    '    - id: gamma',
    '- remove:',
    '    - id: delta',
  ].join('\n'))
  assert.deepEqual(parsed.insertedIds, ['alpha', 'beta'])
  assert.deepEqual(parsed.updatedIds, ['gamma'])
  assert.deepEqual(parsed.removedIds, ['delta'])
})

test('composition: ignores nested config list ids and only collects direct rows', () => {
  const parsed = parsePatchText([
    '- insert:',
    '    - id: top-row',
    '      config:',
    '        items:',
    '          - id: nested-looks-like-row',
    '    - id: second-row',
  ].join('\n'))
  assert.deepEqual(parsed.insertedIds, ['top-row', 'second-row'])
})

test('composition: path guard rejects traversal, absolute paths and drives', () => {
  assert.equal(safePackagePath('./cordis.patch.yml'), 'cordis.patch.yml')
  assert.equal(safePackagePath('patches/a.yml'), 'patches/a.yml')
  assert.equal(safePackagePath('../outside.yml'), undefined)
  assert.equal(safePackagePath('/etc/passwd'), undefined)
  assert.equal(safePackagePath('C:\\temp\\x.yml'), undefined)
  assert.equal(safePackagePath(''), undefined)
})

test('composition: reads bundle patch files from packed entries and reports missing files', () => {
  const manifest = { dsh: { bundle: { patch: './cordis.patch.yml' } } }
  const found = readPatchFiles([entry('cordis.patch.yml', '- insert:\n    - id: a\n')], manifest)
  assert.equal(found.files.length, 1)
  assert.equal(found.files[0].path, 'cordis.patch.yml')
  assert.deepEqual(found.missing, [])
  const missing = readPatchFiles([], manifest)
  assert.equal(missing.files.length, 0)
  assert.deepEqual(missing.missing, ['./cordis.patch.yml'])
})

test('composition: audit flags duplicate insert ids, cross-plugin overrides and external overrides', () => {
  const target = {
    name: 'target-plugin', role: 'target',
    manifest: { dsh: { bundle: { patch: './cordis.patch.yml' } } },
    entries: [entry('cordis.patch.yml', [
      '- insert:',
      '    - id: shared-row',
      '    - id: target-only',
    ].join('\n'))],
  }
  const companion = {
    name: 'companion-plugin', role: 'companion',
    manifest: { dsh: { bundle: { patch: './cordis.patch.yml' } } },
    entries: [entry('cordis.patch.yml', [
      '- insert:',
      '    - id: shared-row',
      '    - id: companion-only',
      '- update:',
      '    - id: target-only',
      '    - id: companion-only',
      '    - id: core-row',
      '- remove:',
      '    - id: another-core-row',
    ].join('\n'))],
  }
  const audit = auditComposition([target, companion])
  assert.equal(audit.plugins.length, 2)
  assert.deepEqual(audit.duplicateInsertIds.map(item => item.id), ['shared-row'])
  assert.equal(audit.crossPluginOverrides.length, 1)
  assert.equal(audit.crossPluginOverrides[0].plugin, 'companion-plugin')
  assert.equal(audit.crossPluginOverrides[0].id, 'target-only')
  assert.deepEqual(audit.crossPluginOverrides[0].targetPlugins, ['target-plugin'])
  assert.deepEqual(audit.externalOverrides.map(item => item.operation + ':' + item.id), ['update:core-row', 'remove:another-core-row'])
  assert.deepEqual(audit.selfOverrides.map(item => item.id), ['companion-only'])
  assert.ok(audit.warnings.some(item => /external\/core row id core-row/.test(item)))
})

test('composition: audit warns when a manifest declares a missing patch file', () => {
  const audit = auditComposition([{ name: 'broken-plugin', role: 'target', manifest: { dsh: { bundle: { patch: './missing.yml' } } }, entries: [] }])
  assert.deepEqual(audit.duplicateInsertIds, [])
  assert.ok(audit.warnings.some(item => /bundle patch file not found/.test(item)))
})

test('composition: understands real DSH rc.5 flat overrides and insert groups', () => {
  const parsed = parsePatchText([
    '- id: system-prompt',
    '  config:',
    '    personaPrefix: hello',
    '- id: session-title-llm',
    '  disabled: true',
    '- insert:',
    '    - id: alpha',
    "      name: '@scope/alpha'",
    '      config:',
    '        items:',
    '          - id: config-data-not-a-row',
    '    - id: group-one',
    '      group: true',
    '      config:',
    '        - id: child-one',
    '          name: child-one',
    '    - name: id-after-name',
    '      id: beta',
  ].join('\n'))
  assert.deepEqual(parsed.insertedIds, ['alpha', 'group-one', 'child-one', 'beta'])
  assert.deepEqual(parsed.updatedIds, ['system-prompt', 'session-title-llm'])
  assert.deepEqual(parsed.removedIds, [])
})

test('composition: flat cross-plugin and external overrides are reported', () => {
  const target = {
    name: 'target-plugin', role: 'target',
    manifest: { dsh: { bundle: { patch: './cordis.patch.yml' } } },
    entries: [entry('cordis.patch.yml', '- insert:\n    - id: target-row\n')],
  }
  const companion = {
    name: 'companion-plugin', role: 'companion',
    manifest: { dsh: { bundle: { patch: './cordis.patch.yml' } } },
    entries: [entry('cordis.patch.yml', [
      '- insert:',
      '    - id: companion-row',
      '- id: target-row',
      '  config: { enabled: false }',
      '- id: companion-row',
      '  disabled: true',
      '- id: external-core-row',
      '  disabled: true',
    ].join('\n'))],
  }
  const audit = auditComposition([target, companion])
  assert.deepEqual(audit.crossPluginOverrides.map(item => item.operation + ':' + item.id), ['update:target-row'])
  assert.deepEqual(audit.selfOverrides.map(item => item.id), ['companion-row'])
  assert.deepEqual(audit.externalOverrides.map(item => item.id), ['external-core-row'])
})

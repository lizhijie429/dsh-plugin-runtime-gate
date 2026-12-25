/**
 * Conservative, dependency-free inspection of DSH bundle patch files.
 *
 * DSH 0.3.0-rc.5 consumes a top-level YAML array of `PatchOptions`: flat
 * id-targeted overrides (`- id: row`) and `- insert:` row lists (whose group
 * rows may carry nested `config:` row lists). The older block-form
 * `- update:` / `- remove:` spelling is still recognised so profiles authored
 * for other toolsets do not silently disappear from the audit.
 */
import { stripPackagePrefix } from './tar.mjs'

const OP_LINE = /^(\s*)-\s+(insert|update|remove)\s*:\s*(?:#.*)?$/
const ROW_ID = /^\s*-\s+id\s*:\s*(?:"([^"]+)"|'([^']+)'|([^\s#]+))/

function normalizeEntryPath(value) {
  return String(value ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
}

/** Normalize a package-relative path; reject traversal, absolute paths and drives. */
export function safePackagePath(value) {
  if (typeof value !== 'string') return undefined
  const raw = normalizeEntryPath(value.trim())
  if (raw === '' || raw.startsWith('/') || /^[A-Za-z]:/.test(raw) || raw.includes('\u0000')) return undefined
  const parts = raw.split('/')
  if (parts.some(part => part === '..')) return undefined
  const normalized = parts.filter(part => part !== '' && part !== '.')
  if (normalized.length === 0) return undefined
  return normalized.join('/')
}

/** Return patch file texts declared by a packed bundle manifest. */
export function readPatchFiles(entries, manifest) {
  const raw = manifest?.dsh?.bundle?.patch
  const requested = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : []
  if (requested.length === 0) return { files: [], missing: [] }
  const byPath = new Map()
  for (const entry of entries ?? []) {
    const rel = normalizeEntryPath(stripPackagePrefix(entry.path))
    if (rel !== '') byPath.set(rel, entry.data)
  }
  const files = []
  const missing = []
  for (const item of requested) {
    const rel = safePackagePath(item)
    const data = rel === undefined ? undefined : byPath.get(rel)
    if (data === undefined) { missing.push(typeof item === 'string' ? item : String(item)); continue }
    files.push({ path: rel, text: Buffer.from(data).toString('utf8') })
  }
  return { files, missing }
}

/** Parse one YAML scalar/ID value without a full YAML dependency. */
function parseScalar(raw) {
  let value = String(raw ?? '').trim()
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try { return JSON.parse(value) } catch { return value.slice(1, -1) }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'")
  const comment = value.search(/\s+#/)
  if (comment >= 0) value = value.slice(0, comment).trim()
  return value
}

function parseKeyValue(text) {
  const match = /^([A-Za-z0-9_.-]+):(?:\s*(.*))?$/.exec(String(text ?? '').trim())
  if (match === null) return null
  return { key: match[1], value: match[2] ?? '' }
}

/** Non-empty, non-comment YAML lines with indentation and trimmed text. */
function patchLines(text) {
  const out = []
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.replace(/^\uFEFF/, '').replace(/\s+$/, '')
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const indent = /^[ ]*/.exec(line)[0].length
    out.push({ indent, text: line.slice(indent) })
  }
  return out
}

/** Parse a YAML sequence of mappings at the first deeper `- ` list. */
function sequenceBlocks(lines, start, end) {
  let seqIndent = null
  for (let index = start; index < end; index += 1) {
    if (lines[index].text.startsWith('- ')) { seqIndent = lines[index].indent; break }
  }
  if (seqIndent === null) return []
  const items = []
  let index = start
  while (index < end) {
    if (lines[index].indent !== seqIndent || !lines[index].text.startsWith('- ')) { index += 1; continue }
    let cursor = index + 1
    while (cursor < end) {
      if (lines[cursor].indent < seqIndent) break
      if (lines[cursor].indent === seqIndent && lines[cursor].text.startsWith('- ')) break
      cursor += 1
    }
    items.push(parseSequenceItem(lines, index, cursor, seqIndent))
    index = cursor
  }
  return items
}

/** Direct mapping fields of one sequence item, with the nested range of each. */
function parseSequenceItem(lines, start, end, seqIndent) {
  const afterDash = lines[start].text.slice(1)
  const leading = /^[ ]*/.exec(afterDash)[0].length
  const keyIndent = seqIndent + 1 + leading
  const fields = []
  const first = parseKeyValue(afterDash.trimStart())
  if (first !== null) fields.push({ ...first, index: start })
  for (let index = start + 1; index < end; index += 1) {
    const line = lines[index]
    if (line.indent !== keyIndent || line.text.startsWith('- ')) continue
    const field = parseKeyValue(line.text)
    if (field !== null) fields.push({ ...field, index })
  }
  for (let position = 0; position < fields.length; position += 1) {
    fields[position].startLine = fields[position].index + 1
    fields[position].endLine = position + 1 < fields.length ? fields[position + 1].index : end
  }
  const idField = fields.find(field => field.key === 'id')
  const groupField = fields.find(field => field.key === 'group')
  const configField = fields.find(field => field.key === 'config')
  return {
    id: idField === undefined ? undefined : parseScalar(idField.value),
    group: groupField !== undefined && /^(?:true|yes|on)$/i.test(parseScalar(groupField.value)),
    fields,
    configRange: configField === undefined ? undefined : { start: configField.startLine, end: configField.endLine },
  }
}

/** Collect row IDs from one sequence, including nested group config children. */
function collectRowIds(lines, start, end) {
  const ids = []
  for (const item of sequenceBlocks(lines, start, end)) {
    if (typeof item.id === 'string' && item.id !== '') ids.push(item.id)
    if (item.group && item.configRange !== undefined) {
      ids.push(...collectRowIds(lines, item.configRange.start, item.configRange.end))
    }
  }
  return ids
}

/** Parse real DSH rc.5 flat patches plus legacy block-style operations. */
export function parsePatchText(text) {
  const insertedIds = []
  const updatedIds = []
  const removedIds = []
  const lines = patchLines(text)
  for (const item of sequenceBlocks(lines, 0, lines.length)) {
    const insert = item.fields.find(field => field.key === 'insert')
    const update = item.fields.find(field => field.key === 'update')
    const remove = item.fields.find(field => field.key === 'remove')
    if (insert !== undefined) {
      insertedIds.push(...collectRowIds(lines, insert.startLine, insert.endLine))
      continue
    }
    if (update !== undefined) {
      updatedIds.push(...collectRowIds(lines, update.startLine, update.endLine))
      continue
    }
    if (remove !== undefined) {
      removedIds.push(...collectRowIds(lines, remove.startLine, remove.endLine))
      continue
    }
    // Flat `- id: target` patch: DSH overrides config/disabled/... on that row.
    if (typeof item.id === 'string' && item.id !== '') updatedIds.push(item.id)
  }
  return { insertedIds, updatedIds, removedIds }
}

/**
 * Audit target + companion bundle patches for composition hazards.
 * @param {Array<{name:string,role:'target'|'companion',manifest:object,entries:Array<{path:string,data:Buffer}>}>} plugins
 */
export function auditComposition(plugins) {
  const audited = []
  const warnings = []
  const insertOwners = new Map()
  for (const plugin of plugins) {
    const { files, missing } = readPatchFiles(plugin.entries, plugin.manifest)
    const insertedIds = []
    const updatedIds = []
    const removedIds = []
    for (const file of files) {
      const parsed = parsePatchText(file.text)
      insertedIds.push(...parsed.insertedIds)
      updatedIds.push(...parsed.updatedIds)
      removedIds.push(...parsed.removedIds)
    }
    for (const item of missing) warnings.push(plugin.name + ': bundle patch file not found in artifact: ' + item)
    audited.push({ name: plugin.name, role: plugin.role, patchFiles: files.map(file => file.path), insertedIds, updatedIds, removedIds })
    for (const id of insertedIds) {
      if (!insertOwners.has(id)) insertOwners.set(id, [])
      insertOwners.get(id).push({ name: plugin.name, role: plugin.role })
    }
  }
  const duplicateInsertIds = []
  for (const [id, owners] of insertOwners) {
    if (owners.length > 1) duplicateInsertIds.push({ id, owners })
  }
  const crossPluginOverrides = []
  const externalOverrides = []
  const selfOverrides = []
  for (const plugin of audited) {
    for (const [operation, ids] of [['update', plugin.updatedIds], ['remove', plugin.removedIds]]) {
      for (const id of ids) {
        const owners = insertOwners.get(id) ?? []
        const otherOwners = owners.filter(owner => owner.name !== plugin.name || owner.role !== plugin.role)
        if (otherOwners.length > 0) {
          crossPluginOverrides.push({ plugin: plugin.name, operation, id, targetPlugins: [...new Set(otherOwners.map(owner => owner.name))] })
        } else if (owners.length === 0) {
          externalOverrides.push({ plugin: plugin.name, operation, id })
        } else {
          selfOverrides.push({ plugin: plugin.name, operation, id })
        }
      }
    }
  }
  for (const item of externalOverrides) warnings.push(item.plugin + ': patch ' + item.operation + ' targets external/core row id ' + item.id)
  for (const item of selfOverrides) warnings.push(item.plugin + ': patch ' + item.operation + ' targets its own inserted row id ' + item.id)
  return { plugins: audited, duplicateInsertIds, crossPluginOverrides, externalOverrides, selfOverrides, warnings }
}

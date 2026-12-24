/**
 * Conservative, dependency-free inspection of DSH bundle patch files.
 * It understands the documented block form (`- insert:` / `- update:` / `- remove:`
 * followed by rows beginning with `- id:`) and reports duplicate insert ids and
 * row override operations for multi-plugin verification.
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

/** Parse the block-form patch operations used by DSH bundles. */
export function parsePatchText(text) {
  const insertedIds = []
  const updatedIds = []
  const removedIds = []
  let current = null
  let opIndent = null
  let rowIndent = null
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.replace(/\uFEFF/g, '')
    if (line.trim() === '' || line.trim().startsWith('#')) continue
    const op = OP_LINE.exec(line)
    if (op !== null) {
      opIndent = op[1].length
      current = op[2]
      rowIndent = null
      continue
    }
    if (current === null) continue
    const indent = /^\s*/.exec(line)[0].length
    if (indent <= (opIndent ?? 0)) {
      if (line.trim().startsWith('-')) current = null
      continue
    }
    const row = ROW_ID.exec(line)
    if (row === null) continue
    if (rowIndent === null) rowIndent = indent
    // Only direct rows under the operation count; nested `- id:` entries in config are ignored.
    if (indent !== rowIndent) continue
    const id = row[1] ?? row[2] ?? row[3]
    if (typeof id !== 'string' || id === '') continue
    if (current === 'insert') insertedIds.push(id)
    else if (current === 'update') updatedIds.push(id)
    else if (current === 'remove') removedIds.push(id)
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

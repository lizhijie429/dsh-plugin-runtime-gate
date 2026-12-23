/** Local verification registry under $DSH_HOME/runtime-gate. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { classifyReceipt, receiptKey, receiptSummary, validateReceipt, RECEIPT_KIND } from './receipt.mjs'

export const STATE_DIR_NAME = 'runtime-gate'
export const REGISTRY_FILENAME = 'registry.json'
export const REGISTRY_SCHEMA_VERSION = 1

function expandHome(value) {
  if (value === '~') return os.homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(os.homedir(), value.slice(2))
  return value
}

/** $DSH_HOME/runtime-gate, or ~/.dsh/runtime-gate; blank DSH_HOME counts as unset. */
export function resolveStateDir(env = process.env) {
  const configured = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  const home = configured !== '' ? path.resolve(expandHome(configured)) : path.join(os.homedir(), '.dsh')
  return path.join(home, STATE_DIR_NAME)
}

export function registryPath(stateDir) {
  return path.join(stateDir, REGISTRY_FILENAME)
}

export function createEmptyRegistry() {
  return { schemaVersion: REGISTRY_SCHEMA_VERSION, receipts: [] }
}

export function readRegistry(stateDir) {
  const file = registryPath(stateDir)
  const warnings = []
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { ...createEmptyRegistry(), warnings }
    warnings.push('cannot read registry: ' + (error instanceof Error ? error.message : String(error)))
    return { ...createEmptyRegistry(), warnings }
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  let raw
  try { raw = JSON.parse(text) } catch { warnings.push('registry is not valid JSON; ignoring its contents'); return { ...createEmptyRegistry(), warnings } }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || raw.schemaVersion !== REGISTRY_SCHEMA_VERSION || !Array.isArray(raw.receipts)) {
    warnings.push('registry has an unexpected shape or schemaVersion; ignoring its contents')
    return { ...createEmptyRegistry(), warnings }
  }
  const receipts = raw.receipts.filter(item => validateReceipt(item).ok)
  if (receipts.length !== raw.receipts.length) warnings.push('ignored ' + (raw.receipts.length - receipts.length) + ' invalid or tampered receipt record(s)')
  return { schemaVersion: REGISTRY_SCHEMA_VERSION, receipts, warnings }
}

export function writeFileAtomic(file, text) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const temp = file + '.tmp-' + process.pid + '-' + Date.now()
  fs.writeFileSync(temp, text, 'utf8')
  try {
    fs.renameSync(temp, file)
  } catch {
    try { fs.unlinkSync(file) } catch {}
    try { fs.renameSync(temp, file) } catch (error) {
      try { fs.unlinkSync(temp) } catch {}
      throw error
    }
  }
}

export function writeRegistry(stateDir, registry) {
  const payload = { schemaVersion: REGISTRY_SCHEMA_VERSION, receipts: registry.receipts }
  writeFileAtomic(registryPath(stateDir), JSON.stringify(payload, null, 2) + '\n')
}

export function upsertReceipt(stateDir, receipt, { keepHistory = 50 } = {}) {
  const validation = validateReceipt(receipt)
  if (!validation.ok) throw new Error('refusing to store an invalid receipt: ' + validation.errors.join('; '))
  const registry = readRegistry(stateDir)
  const key = receiptKey(receipt)
  const receipts = registry.receipts.filter(item => receiptKey(item) !== key)
  receipts.push(receipt)
  receipts.sort((a, b) => String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? '')))
  const limit = Number.isInteger(keepHistory) && keepHistory >= 1 ? keepHistory : 50
  const next = { schemaVersion: REGISTRY_SCHEMA_VERSION, receipts: receipts.slice(0, limit) }
  writeRegistry(stateDir, next)
  return { registry: next, warnings: registry.warnings }
}

/**
 * Pick the best receipt for an installed plugin and classify it against the current tuple.
 * @param {string} stateDir
 * @param {string} name
 * @param {{currentDshVersion?:string,installedVersion?:string,platform?:string,arch?:string,maxAgeDays?:number,now?:number}} [context]
 */
export function statusForPlugin(stateDir, name, context = {}) {
  const registry = readRegistry(stateDir)
  const candidates = registry.receipts
    .filter(receipt => receipt.subject?.name === name)
    .sort((a, b) => String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? '')))
  if (candidates.length === 0) return { state: 'unverified', reasons: ['no-receipt'], latest: null, receiptCount: 0, ageDays: null, warnings: registry.warnings }
  const exactRuntime = candidates.find(receipt =>
    (context.currentDshVersion === undefined || receipt.runtime?.dshVersion === context.currentDshVersion)
    && (context.platform === undefined || receipt.runtime?.platform === context.platform)
    && (context.arch === undefined || receipt.runtime?.arch === context.arch))
  const chosen = exactRuntime ?? candidates[0]
  const classification = classifyReceipt(chosen, context)
  return { ...classification, latest: receiptSummary(chosen), receiptCount: candidates.length, warnings: registry.warnings }
}

function walkJsonFiles(root, out, depth = 0) {
  if (depth > 8 || out.length > 2000) return
  let stat
  try { stat = fs.statSync(root) } catch { return }
  if (stat.isFile()) { if (root.toLowerCase().endsWith('.json')) out.push(root); return }
  if (!stat.isDirectory()) return
  let entries
  try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { return }
  for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : 1)) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    walkJsonFiles(path.join(root, entry.name), out, depth + 1)
  }
}

/** Read all receipt JSON files from files/directories (for `matrix --merge`). */
export function collectReceiptsFromPaths(paths) {
  const files = []
  for (const entry of paths) walkJsonFiles(path.resolve(entry), files)
  const seen = new Set()
  const receipts = []
  const warnings = []
  let invalidReceipts = 0
  for (const file of files) {
    let raw
    try {
      let text = fs.readFileSync(file, 'utf8')
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
      raw = JSON.parse(text)
    } catch { continue }
    const list = Array.isArray(raw) ? raw : [raw]
    for (const item of list) {
      if (item === null || typeof item !== 'object' || item.kind !== RECEIPT_KIND) continue
      if (!validateReceipt(item).ok) { invalidReceipts += 1; continue }
      const key = item.receiptDigest
      if (seen.has(key)) continue
      seen.add(key)
      receipts.push(item)
    }
  }
  if (invalidReceipts > 0) warnings.push('ignored ' + invalidReceipts + ' invalid or tampered receipt file(s)')
  if (receipts.length === 0) warnings.push('no receipt files found in the supplied paths')
  return { receipts, warnings, filesScanned: files.length }
}

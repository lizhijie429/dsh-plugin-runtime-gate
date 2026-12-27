/** Receipt v1, matrix aggregation and staleness rules. */
import { createHash } from 'node:crypto'

export const RECEIPT_KIND = 'dsh-plugin-runtime-gate/receipt'
export const MATRIX_KIND = 'dsh-plugin-runtime-gate/matrix'
export const LEVELS = Object.freeze(['L0', 'L1', 'L2', 'L3', 'L4', 'L5'])

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue
      out[key] = canonical(value[key])
    }
    return out
  }
  return value
}

export function stableStringify(value) {
  return JSON.stringify(canonical(value))
}

export function computeReceiptDigest(receipt) {
  const copy = { ...receipt }
  delete copy.receiptDigest
  return 'sha256:' + createHash('sha256').update(stableStringify(copy)).digest('hex')
}

export function finalizeReceipt(receipt) {
  const copy = { ...receipt }
  delete copy.receiptDigest
  return { ...copy, receiptDigest: computeReceiptDigest(copy) }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const VERDICTS = new Set(['pass', 'fail', 'inconclusive'])
const CHECK_LEVELS = new Set([...LEVELS, 'META'])
const CHECK_STATUSES = new Set(['pass', 'fail', 'inconclusive', 'skip'])

export function validateReceipt(receipt) {
  const errors = []
  if (!isPlainObject(receipt)) return { ok: false, errors: ['receipt must be an object'] }
  if (receipt.schemaVersion !== 1) errors.push('schemaVersion must be 1')
  if (receipt.kind !== RECEIPT_KIND) errors.push('kind must be ' + RECEIPT_KIND)
  if (!isPlainObject(receipt.runner) || typeof receipt.runner.name !== 'string' || typeof receipt.runner.version !== 'string') errors.push('runner.name/version required')
  if (!isPlainObject(receipt.subject) || typeof receipt.subject.name !== 'string' || typeof receipt.subject.version !== 'string') errors.push('subject.name/version required')
  if (!isPlainObject(receipt.runtime) || typeof receipt.runtime.dshVersion !== 'string' || typeof receipt.runtime.platform !== 'string' || typeof receipt.runtime.arch !== 'string') errors.push('runtime.dshVersion/platform/arch required')
  if (typeof receipt.startedAt !== 'string' || !Number.isFinite(Date.parse(receipt.startedAt))) errors.push('startedAt must be an ISO date-time')
  if (typeof receipt.durationMs !== 'number' || !Number.isFinite(receipt.durationMs) || receipt.durationMs < 0) errors.push('durationMs must be a non-negative number')
  if (!isPlainObject(receipt.declared) || !(receipt.declared.admitted === null || typeof receipt.declared.admitted === 'boolean')) errors.push('declared.admitted must be boolean or null')
  if (receipt.declared?.exempted !== undefined && typeof receipt.declared.exempted !== 'boolean') errors.push('declared.exempted must be boolean when present')
  if (receipt.declared?.exemption !== undefined && receipt.declared.exemption !== null && receipt.declared.exemption !== 'temp-exact-version') errors.push('declared.exemption invalid')
  if (receipt.environment !== undefined) {
    const env = receipt.environment
    if (!isPlainObject(env) || !isPlainObject(env.pnpm) || !isPlainObject(env.install)) errors.push('environment must contain pnpm and install objects')
    else {
      if (env.pnpm.policySource !== 'isolated-default' && env.pnpm.policySource !== 'cli') errors.push('environment.pnpm.policySource invalid')
      if (!(env.pnpm.strictDepBuilds === null || typeof env.pnpm.strictDepBuilds === 'boolean')) errors.push('environment.pnpm.strictDepBuilds invalid')
      if (!isPlainObject(env.pnpm.allowBuilds) || Object.values(env.pnpm.allowBuilds).some(value => typeof value !== 'boolean')) errors.push('environment.pnpm.allowBuilds invalid')
      if (!Number.isInteger(env.install.timeoutMs) || env.install.timeoutMs < 1) errors.push('environment.install.timeoutMs invalid')
      if (typeof env.install.preferOffline !== 'boolean' || typeof env.install.offline !== 'boolean') errors.push('environment.install offline flags invalid')
      if (env.install.storeMode !== 'default' && env.install.storeMode !== 'explicit') errors.push('environment.install.storeMode invalid')
      if (env.hostServices !== 'none' && env.hostServices !== 'web') errors.push('environment.hostServices invalid')
    }
  }
  if (receipt.subject?.sourceGit !== undefined && receipt.subject.sourceGit !== null) {
    const git = receipt.subject.sourceGit
    if (!isPlainObject(git) || typeof git.commit !== 'string' || git.commit === '' || !(git.dirty === null || typeof git.dirty === 'boolean')) errors.push('subject.sourceGit invalid')
  }
  if (receipt.subject?.upgradeFrom !== undefined && receipt.subject.upgradeFrom !== null) {
    const old = receipt.subject.upgradeFrom
    if (!isPlainObject(old) || typeof old.name !== 'string' || typeof old.version !== 'string') errors.push('subject.upgradeFrom invalid')
  }
  if (receipt.observations?.companions !== undefined && !Array.isArray(receipt.observations.companions)) errors.push('observations.companions must be an array when present')
  if (receipt.observations?.composition !== undefined && receipt.observations.composition !== null && !isPlainObject(receipt.observations.composition)) errors.push('observations.composition must be an object or null when present')
  if (receipt.observations?.hookEntryCounts !== undefined) {
    const counts = receipt.observations.hookEntryCounts
    if (!isPlainObject(counts) || Object.values(counts).some(value => !Number.isInteger(value) || value < 0)) errors.push('observations.hookEntryCounts must map event names to non-negative integers when present')
  }
  if (receipt.observations?.hookChainViolations !== undefined) {
    const violations = receipt.observations.hookChainViolations
    if (!Array.isArray(violations)) errors.push('observations.hookChainViolations must be an array when present')
    else {
      for (const [index, item] of violations.entries()) {
        const prefix = 'observations.hookChainViolations[' + index + ']'
        if (!isPlainObject(item)) {
          errors.push(prefix + ' must be an object')
          continue
        }
        if (typeof item.event !== 'string') errors.push(prefix + '.event must be a string')
        if (typeof item.phase !== 'string') errors.push(prefix + '.phase must be a string')
        if (!Number.isInteger(item.after) || item.after < 0) errors.push(prefix + '.after must be a non-negative integer')
        if (typeof item.rehung !== 'boolean') errors.push(prefix + '.rehung must be a boolean')
      }
    }
  }
  if (!VERDICTS.has(receipt.verdict)) errors.push('verdict must be pass|fail|inconclusive')
  if (!LEVELS.includes(receipt.highestLevel)) errors.push('highestLevel invalid')
  if (!Array.isArray(receipt.checks)) errors.push('checks must be an array')
  else {
    for (const [index, item] of receipt.checks.entries()) {
      if (!isPlainObject(item) || typeof item.id !== 'string' || item.id.length === 0) errors.push('checks[' + index + '].id required')
      else {
        if (!CHECK_LEVELS.has(item.level)) errors.push('checks[' + index + '].level invalid')
        if (!CHECK_STATUSES.has(item.status)) errors.push('checks[' + index + '].status invalid')
      }
    }
  }
  if (!isPlainObject(receipt.observations)) errors.push('observations must be an object')
  if (!Array.isArray(receipt.warnings)) errors.push('warnings must be an array')
  if (!isPlainObject(receipt.summary)) errors.push('summary must be an object')
  if (typeof receipt.receiptDigest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(receipt.receiptDigest)) errors.push('receiptDigest is missing or malformed')
  else if (receipt.receiptDigest !== computeReceiptDigest(receipt)) errors.push('receiptDigest does not match receipt content')
  return { ok: errors.length === 0, errors }
}

export function receiptKey(receipt) {
  return [
    receipt.subject?.name,
    receipt.subject?.version,
    receipt.subject?.filesSha256 ?? receipt.subject?.tarballSha512 ?? '',
    receipt.runtime?.dshVersion,
    receipt.runtime?.platform,
    receipt.runtime?.arch,
    receipt.runner?.version,
  ].join('|')
}

export function receiptSummary(receipt) {
  return {
    name: receipt.subject?.name,
    version: receipt.subject?.version,
    dshVersion: receipt.runtime?.dshVersion,
    platform: receipt.runtime?.platform,
    arch: receipt.runtime?.arch,
    runnerVersion: receipt.runner?.version,
    startedAt: receipt.startedAt,
    verdict: receipt.verdict,
    highestLevel: receipt.highestLevel,
    receiptDigest: receipt.receiptDigest,
    filesSha256: receipt.subject?.filesSha256,
    tarballSha512: receipt.subject?.tarballSha512,
    checkCounts: summarizeChecks(receipt.checks),
  }
}

export function summarizeChecks(checks) {
  const counts = { pass: 0, fail: 0, inconclusive: 0, skip: 0 }
  for (const item of Array.isArray(checks) ? checks : []) {
    if (Object.hasOwn(counts, item?.status)) counts[item.status] += 1
  }
  return counts
}

/**
 * Derive the UI status of one receipt against the currently installed/running tuple.
 * @param {object} receipt
 * @param {{currentDshVersion?:string,installedVersion?:string,maxAgeDays?:number,platform?:string,arch?:string,now?:number}} [context]
 */
export function classifyReceipt(receipt, context = {}) {
  const now = context.now ?? Date.now()
  const started = Date.parse(receipt.startedAt ?? '')
  const ageDays = Number.isFinite(started) ? Math.max(0, (now - started) / 86400000) : Number.POSITIVE_INFINITY
  const reasons = []
  if (typeof context.currentDshVersion === 'string' && context.currentDshVersion !== '' && receipt.runtime?.dshVersion !== context.currentDshVersion) reasons.push('dsh-version-changed')
  if (typeof context.installedVersion === 'string' && context.installedVersion !== '' && receipt.subject?.version !== context.installedVersion) reasons.push('plugin-version-changed')
  if (typeof context.platform === 'string' && context.platform !== '' && receipt.runtime?.platform !== context.platform) reasons.push('platform-mismatch')
  if (typeof context.arch === 'string' && context.arch !== '' && receipt.runtime?.arch !== context.arch) reasons.push('arch-mismatch')
  const roundedAge = Number.isFinite(ageDays) ? Math.round(ageDays * 10) / 10 : null
  if (reasons.length > 0) return { state: 'stale', reasons, ageDays: roundedAge }
  if (receipt.verdict === 'fail') return { state: 'failed', reasons: ['verification-failed'], ageDays: roundedAge }
  if (receipt.verdict === 'inconclusive') return { state: 'inconclusive', reasons: ['inconclusive'], ageDays: roundedAge }
  const maxAgeDays = Number.isInteger(context.maxAgeDays) ? context.maxAgeDays : 7
  if (roundedAge !== null && roundedAge > maxAgeDays) return { state: 'aged', reasons: ['older-than-max-age'], ageDays: roundedAge }
  const checks = Array.isArray(receipt.checks) ? receipt.checks : []
  const scenarioPassed = checks.some(item => item.level === 'L4' && item.status === 'pass')
  if (scenarioPassed) return { state: 'verified-scenarios', reasons: [], ageDays: roundedAge }
  if (['L3', 'L4', 'L5'].includes(receipt.highestLevel)) return { state: 'verified-loop', reasons: [], ageDays: roundedAge }
  if (['L1', 'L2'].includes(receipt.highestLevel)) return { state: 'boot-only', reasons: [], ageDays: roundedAge }
  return { state: 'unverified', reasons: [], ageDays: roundedAge }
}

export function buildMatrix(receipts, { generatedAt = new Date().toISOString(), warnings: initialWarnings = [] } = {}) {
  const subjects = new Map()
  const warnings = Array.isArray(initialWarnings) ? initialWarnings.filter(item => typeof item === 'string') : []
  for (const [index, receipt] of [...receipts].entries()) {
    const validation = receipt?.kind === RECEIPT_KIND ? validateReceipt(receipt) : { ok: false, errors: ['kind mismatch'] }
    if (!validation.ok) {
      warnings.push('ignored invalid receipt #' + (index + 1) + ': ' + validation.errors.join('; '))
      continue
    }
    const subjectKey = [receipt.subject?.name, receipt.subject?.version, receipt.subject?.filesSha256 ?? receipt.subject?.tarballSha512].join('|')
    if (!subjects.has(subjectKey)) {
      subjects.set(subjectKey, {
        name: receipt.subject?.name,
        version: receipt.subject?.version,
        tarballSha512: receipt.subject?.tarballSha512 ?? null,
        filesSha256: receipt.subject?.filesSha256 ?? null,
        cells: [],
      })
    }
    const subject = subjects.get(subjectKey)
    const tupleKey = [receipt.runtime?.dshVersion, receipt.runtime?.platform, receipt.runtime?.arch, receipt.runner?.version].join('|')
    const existingIndex = subject.cells.findIndex(cell => cell.tupleKey === tupleKey)
    const cell = {
      tupleKey,
      dshVersion: receipt.runtime?.dshVersion,
      platform: receipt.runtime?.platform,
      arch: receipt.runtime?.arch,
      nodeVersion: receipt.runtime?.nodeVersion ?? null,
      runnerVersion: receipt.runner?.version,
      declaredAdmitted: receipt.declared?.admitted ?? null,
      verdict: receipt.verdict,
      highestLevel: receipt.highestLevel,
      verifiedAt: receipt.startedAt,
      receiptDigest: receipt.receiptDigest,
    }
    if (existingIndex === -1) subject.cells.push(cell)
    else if (String(cell.verifiedAt) >= String(subject.cells[existingIndex].verifiedAt ?? '')) subject.cells[existingIndex] = cell
  }
  const list = [...subjects.values()].map(subject => {
    const cells = subject.cells.map(({ tupleKey: _tupleKey, ...cell }) => cell).sort((a, b) => {
      const av = [a.dshVersion, a.platform, a.arch].join('|')
      const bv = [b.dshVersion, b.platform, b.arch].join('|')
      return av < bv ? -1 : av > bv ? 1 : 0
    })
    return { ...subject, cells }
  }).sort((a, b) => (a.name + '@' + a.version) < (b.name + '@' + b.version) ? -1 : 1)
  return {
    schemaVersion: 1,
    kind: MATRIX_KIND,
    generatedAt,
    ...(warnings.length > 0 ? { warnings } : {}),
    subjects: list,
  }
}

export function matrixToMarkdown(matrix) {
  const lines = [
    '# DSH Runtime Gate compatibility matrix',
    '',
    'Generated: ' + matrix.generatedAt + '. Observed evidence only; not an official endorsement or security audit.',
    '',
    '| Plugin | DSH | Platform | Declared | Observed | Verified at | Receipt |',
    '|---|---|---|---|---|---|---|',
  ]
  for (const subject of matrix.subjects) {
    for (const cell of subject.cells) {
      const declared = cell.declaredAdmitted === null ? 'unknown' : cell.declaredAdmitted ? 'admitted' : 'rejected'
      const observed = cell.verdict === 'pass' ? 'pass@' + cell.highestLevel : cell.verdict
      const receipt = cell.receiptDigest ? cell.receiptDigest.slice(7, 19) : '—'
      lines.push('| ' + [subject.name + '@' + subject.version, cell.dshVersion, cell.platform + '-' + cell.arch, declared, observed, cell.verifiedAt, receipt].join(' | ') + ' |')
    }
  }
  if (matrix.subjects.length === 0) lines.push('| — | — | — | — | — | — | — |')
  const warnings = Array.isArray(matrix.warnings) ? matrix.warnings.filter(item => typeof item === 'string' && item.length > 0) : []
  if (warnings.length > 0) {
    lines.push('', '## Warnings', '')
    for (const warning of warnings) lines.push('- ' + warning.replace(/\r?\n/g, ' '))
  }
  lines.push('', 'Cell observed values mean: `pass@L3` = install + activate + real headless loop + hooks + probe tool; `pass@L4` = additionally author-declared scenarios; `pass@L5` = additionally clean uninstall.')
  return lines.join('\n') + '\n'
}

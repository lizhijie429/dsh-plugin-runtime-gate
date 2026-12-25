/**
 * Host configuration for dsh-plugin-runtime-gate.
 *
 * The schema in lib/schema.mjs is intentionally permissive; this module owns
 * normalization so a malformed legacy value never stops the plugin from mounting.
 *
 * @module dsh-plugin-runtime-gate/config
 */

export const DEFAULTS = Object.freeze({
  enabled: true,
  showInSettings: false,
  maxAgeDays: 7,
  autoVerify: 'off',
  runtimePath: '',
  keepHistory: 50,
})

export const AUTO_VERIFY_MODES = Object.freeze(['off', 'on-stale'])

export const CONFIG_FIELDS = Object.freeze([
  { key: 'enabled', type: 'boolean' },
  { key: 'showInSettings', type: 'boolean' },
  { key: 'maxAgeDays', type: 'number', min: 1, max: 365 },
  { key: 'autoVerify', type: 'enum', options: AUTO_VERIFY_MODES },
  { key: 'runtimePath', type: 'string', allowEmpty: true, maxLength: 2048 },
  { key: 'keepHistory', type: 'number', min: 1, max: 500 },
])

/** Read the current plain config from a volatile ref or a plain object. */
export function currentConfigValue(raw) {
  if (raw !== null && typeof raw === 'object' && typeof raw.get === 'function') {
    try {
      return raw.get()
    } catch {
      /* fall through */
    }
  }
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : undefined
}

/**
 * Normalize unknown input into the documented Host config.
 * @param {unknown} raw
 * @returns {{enabled:boolean,maxAgeDays:number,autoVerify:'off'|'on-stale',runtimePath:string,keepHistory:number,warnings:string[]}}
 */
export function normalizeConfig(raw) {
  const input = currentConfigValue(raw) ?? {}
  const warnings = []
  const out = { ...DEFAULTS, warnings }

  if (Object.hasOwn(input, 'enabled')) {
    if (typeof input.enabled === 'boolean') out.enabled = input.enabled
    else warnings.push('enabled must be a boolean; using default true')
  }

  if (Object.hasOwn(input, 'showInSettings')) {
    if (typeof input.showInSettings === 'boolean') out.showInSettings = input.showInSettings
    else warnings.push('showInSettings must be a boolean; using default false')
  }

  if (Object.hasOwn(input, 'maxAgeDays')) {
    const n = Number(input.maxAgeDays)
    if (Number.isInteger(n) && n >= 1 && n <= 365) out.maxAgeDays = n
    else warnings.push('maxAgeDays must be an integer from 1 to 365; using default 7')
  }

  if (Object.hasOwn(input, 'autoVerify')) {
    const v = String(input.autoVerify)
    if (AUTO_VERIFY_MODES.includes(v)) out.autoVerify = v
    else warnings.push('autoVerify must be off or on-stale; using off')
  }

  if (Object.hasOwn(input, 'runtimePath')) {
    if (typeof input.runtimePath === 'string') {
      const text = input.runtimePath.trim()
      if (text.length <= 2048 && !text.includes('\u0000')) out.runtimePath = text
      else warnings.push('runtimePath is too long or contains NUL; using empty')
    } else {
      warnings.push('runtimePath must be a string; using empty')
    }
  }

  if (Object.hasOwn(input, 'keepHistory')) {
    const n = Number(input.keepHistory)
    if (Number.isInteger(n) && n >= 1 && n <= 500) out.keepHistory = n
    else warnings.push('keepHistory must be an integer from 1 to 500; using default 50')
  }

  return out
}

/** Plain config values only (no warnings) for API snapshots and conflict checks. */
export function liveConfigValues(config) {
  return {
    enabled: config.enabled !== false,
    showInSettings: config.showInSettings === true,
    maxAgeDays: Number.isInteger(config.maxAgeDays) ? config.maxAgeDays : DEFAULTS.maxAgeDays,
    autoVerify: AUTO_VERIFY_MODES.includes(config.autoVerify) ? config.autoVerify : DEFAULTS.autoVerify,
    runtimePath: typeof config.runtimePath === 'string' ? config.runtimePath : DEFAULTS.runtimePath,
    keepHistory: Number.isInteger(config.keepHistory) ? config.keepHistory : DEFAULTS.keepHistory,
  }
}

/** Fields that differ between the live config and the revision the page rendered. */
export function findConfigConflicts(config, base) {
  if (base === null || typeof base !== 'object' || Array.isArray(base)) return []
  const live = liveConfigValues(config)
  const conflicts = []
  for (const field of CONFIG_FIELDS) {
    if (!Object.hasOwn(base, field.key)) continue
    const expected = base[field.key]
    if (field.type === 'number') {
      if (Number(expected) !== live[field.key]) conflicts.push({ key: field.key, live: live[field.key], base: expected })
    } else if (String(expected ?? '') !== String(live[field.key] ?? '')) {
      conflicts.push({ key: field.key, live: live[field.key], base: expected })
    }
  }
  return conflicts
}

/** Validate and normalize a patch of config values submitted by the page. */
export function normalizeConfigPatch(values) {
  if (values === null || typeof values !== 'object' || Array.isArray(values)) {
    return { ok: false, error: 'values must be an object' }
  }
  const patch = {}
  for (const field of CONFIG_FIELDS) {
    if (!Object.hasOwn(values, field.key)) continue
    const value = values[field.key]
    if (field.type === 'boolean') {
      if (typeof value !== 'boolean') return { ok: false, error: field.key + ' must be a boolean' }
      patch[field.key] = value
    } else if (field.type === 'enum') {
      if (!field.options.includes(String(value))) return { ok: false, error: field.key + ' has an invalid option' }
      patch[field.key] = String(value)
    } else if (field.type === 'number') {
      const n = Number(value)
      if (!Number.isInteger(n) || n < field.min || n > field.max) {
        return { ok: false, error: field.key + ' must be an integer from ' + field.min + ' to ' + field.max }
      }
      patch[field.key] = n
    } else {
      if (typeof value !== 'string') return { ok: false, error: field.key + ' must be a string' }
      const text = value.trim()
      if (text.length === 0 && field.allowEmpty !== true) return { ok: false, error: field.key + ' must not be empty' }
      if (field.maxLength !== undefined && text.length > field.maxLength) {
        return { ok: false, error: field.key + ' is too long' }
      }
      if (text.includes('\u0000')) return { ok: false, error: field.key + ' contains NUL' }
      patch[field.key] = text
    }
  }
  if (Object.keys(patch).length === 0) return { ok: false, error: 'no editable fields supplied' }
  return { ok: true, patch }
}

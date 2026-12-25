/**
 * Author-declared L4 scenarios: dsh-plugin-runtime-gate.config.json.
 * These scenarios are the only place where the verifier calls a plugin's own tools.
 *
 * @module dsh-plugin-runtime-gate/scenario
 */
import fs from 'node:fs'
import path from 'node:path'

export const SCENARIO_CONFIG_FILENAME = 'dsh-plugin-runtime-gate.config.json'

export class ScenarioConfigError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ScenarioConfigError'
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function stringArray(value, field, { allowEmpty = true } = {}) {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new ScenarioConfigError(field + ' must be an array of strings')
  if (!allowEmpty && value.length === 0) throw new ScenarioConfigError(field + ' must not be empty')
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new ScenarioConfigError(field + '[' + index + '] must be a non-empty string')
    }
    return item.trim()
  })
}

function normalizeToolCallExpectation(raw, field) {
  if (typeof raw === 'string' && raw.trim() !== '') return { name: raw.trim(), status: 'ok', input: undefined }
  if (!isPlainObject(raw)) throw new ScenarioConfigError(field + ' must be a tool name or an object')
  if (typeof raw.name !== 'string' || raw.name.trim() === '') throw new ScenarioConfigError(field + '.name must be a non-empty string')
  const status = raw.status === undefined ? 'ok' : String(raw.status)
  if (status !== 'ok' && status !== 'error') throw new ScenarioConfigError(field + '.status must be ok or error')
  if (raw.input !== undefined && !isPlainObject(raw.input)) throw new ScenarioConfigError(field + '.input must be an object')
  return { name: raw.name.trim(), status, input: raw.input }
}

/**
 * Validate a scenario document.
 * @param {unknown} raw
 * @param {{baseDir?:string}} [options]
 */
export function normalizeScenarioConfig(raw, { baseDir = process.cwd() } = {}) {
  if (!isPlainObject(raw)) throw new ScenarioConfigError('scenario config must be a JSON object')
  if (raw.schemaVersion !== 1) throw new ScenarioConfigError('scenario config schemaVersion must be 1')
  if (!Array.isArray(raw.scenarios) || raw.scenarios.length === 0) {
    throw new ScenarioConfigError('scenarios must be a non-empty array')
  }
  if (raw.scenarios.length > 20) throw new ScenarioConfigError('scenarios supports at most 20 entries')
  const names = new Set()
  const scenarios = raw.scenarios.map((entry, index) => {
    const prefix = 'scenarios[' + index + ']'
    if (!isPlainObject(entry)) throw new ScenarioConfigError(prefix + ' must be an object')
    if (typeof entry.name !== 'string' || entry.name.trim() === '') throw new ScenarioConfigError(prefix + '.name must be a non-empty string')
    const name = entry.name.trim()
    if (names.has(name)) throw new ScenarioConfigError(prefix + '.name duplicates an earlier scenario: ' + name)
    names.add(name)
    if (typeof entry.prompt !== 'string' || entry.prompt.trim() === '') throw new ScenarioConfigError(prefix + '.prompt must be a non-empty string')
    if (!Array.isArray(entry.llm) || entry.llm.length === 0 || entry.llm.length > 50) {
      throw new ScenarioConfigError(prefix + '.llm must be an array with 1 to 50 steps')
    }
    const llm = entry.llm.map((step, stepIndex) => {
      const sp = prefix + '.llm[' + stepIndex + ']'
      if (!isPlainObject(step)) throw new ScenarioConfigError(sp + ' must be an object')
      const hasTool = Object.hasOwn(step, 'tool')
      const hasText = Object.hasOwn(step, 'text')
      if (hasTool === hasText) throw new ScenarioConfigError(sp + ' must contain exactly one of tool or text')
      if (hasTool) {
        if (typeof step.tool !== 'string' || step.tool.trim() === '') throw new ScenarioConfigError(sp + '.tool must be a non-empty string')
        if (step.input !== undefined && !isPlainObject(step.input)) throw new ScenarioConfigError(sp + '.input must be an object')
        return { kind: 'tool', tool: step.tool.trim(), input: step.input ?? {} }
      }
      if (typeof step.text !== 'string') throw new ScenarioConfigError(sp + '.text must be a string')
      return { kind: 'text', text: step.text }
    })
    const exp = entry.expect === undefined ? {} : entry.expect
    if (!isPlainObject(exp)) throw new ScenarioConfigError(prefix + '.expect must be an object')
    const exitCode = exp.exitCode === undefined ? 0 : Number(exp.exitCode)
    if (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255) throw new ScenarioConfigError(prefix + '.expect.exitCode must be an integer from 0 to 255')
    if (exp.toolResultContains !== undefined && typeof exp.toolResultContains !== 'string') throw new ScenarioConfigError(prefix + '.expect.toolResultContains must be a string')
    if (exp.finalTextContains !== undefined && typeof exp.finalTextContains !== 'string') throw new ScenarioConfigError(prefix + '.expect.finalTextContains must be a string')
    if (exp.toolCalls !== undefined && !Array.isArray(exp.toolCalls)) throw new ScenarioConfigError(prefix + '.expect.toolCalls must be an array')
    return {
      name,
      prompt: entry.prompt.trim(),
      llm,
      expect: {
        toolsAvailable: stringArray(exp.toolsAvailable, prefix + '.expect.toolsAvailable'),
        toolCalls: (exp.toolCalls ?? []).map((call, i) => normalizeToolCallExpectation(call, prefix + '.expect.toolCalls[' + i + ']')),
        toolResultContains: exp.toolResultContains,
        systemPromptContains: stringArray(exp.systemPromptContains, prefix + '.expect.systemPromptContains'),
        workspaceChanges: stringArray(exp.workspaceChanges, prefix + '.expect.workspaceChanges'),
        exitCode,
        finalTextContains: exp.finalTextContains,
      },
    }
  })
  let profilePatch
  if (raw.profilePatch !== undefined) {
    if (typeof raw.profilePatch !== 'string' || raw.profilePatch.trim() === '') throw new ScenarioConfigError('profilePatch must be a non-empty string')
    const rawPatch = raw.profilePatch.trim()
    const segments = rawPatch.split(/[\\/]+/)
    if (path.isAbsolute(rawPatch) || /^[A-Za-z]:/.test(rawPatch) || rawPatch.startsWith('\\\\') || segments.includes('..')) {
      throw new ScenarioConfigError('profilePatch must be a package-relative path without absolute or parent-directory segments: ' + raw.profilePatch)
    }
    const base = path.resolve(baseDir)
    profilePatch = path.resolve(base, rawPatch)
    const relative = path.relative(base, profilePatch)
    if (relative === '' || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new ScenarioConfigError('profilePatch must stay inside the plugin/config directory: ' + raw.profilePatch)
    }
    let stat
    try { stat = fs.statSync(profilePatch) } catch { throw new ScenarioConfigError('profilePatch file does not exist: ' + raw.profilePatch) }
    if (!stat.isFile()) throw new ScenarioConfigError('profilePatch must name a regular file: ' + raw.profilePatch)
    // A symlink inside the package must not point at an arbitrary host file.
    try {
      const realBase = fs.realpathSync(base)
      const realFile = fs.realpathSync(profilePatch)
      const realRelative = path.relative(realBase, realFile)
      if (realRelative === '' || realRelative === '..' || realRelative.startsWith('..' + path.sep) || path.isAbsolute(realRelative)) {
        throw new ScenarioConfigError('profilePatch must stay inside the plugin/config directory after resolving symlinks: ' + raw.profilePatch)
      }
    } catch (error) {
      if (error instanceof ScenarioConfigError) throw error
      throw new ScenarioConfigError('profilePatch cannot be resolved: ' + raw.profilePatch)
    }
  }
  let timeoutSec
  if (raw.timeoutSec !== undefined) {
    const n = Number(raw.timeoutSec)
    if (!Number.isInteger(n) || n < 1 || n > 600) throw new ScenarioConfigError('timeoutSec must be an integer from 1 to 600')
    timeoutSec = n
  }
  const activationWorkspaceChanges = stringArray(raw.activationWorkspaceChanges, 'activationWorkspaceChanges')
  return { schemaVersion: 1, scenarios, profilePatch, timeoutSec, activationWorkspaceChanges }
}

/** Read and validate a scenario config file. */
export function readScenarioConfig(filePath) {
  const absolute = path.resolve(filePath)
  let text
  try {
    text = fs.readFileSync(absolute, 'utf8')
  } catch (error) {
    throw new ScenarioConfigError('cannot read scenario config: ' + (error instanceof Error ? error.message : String(error)))
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  let raw
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new ScenarioConfigError('scenario config is not valid JSON: ' + (error instanceof Error ? error.message : String(error)))
  }
  return normalizeScenarioConfig(raw, { baseDir: path.dirname(absolute) })
}

/** Find the default config file in a plugin directory, if present. */
export function findScenarioConfig(pluginDir) {
  const candidate = path.join(pluginDir, SCENARIO_CONFIG_FILENAME)
  return fs.existsSync(candidate) ? candidate : undefined
}

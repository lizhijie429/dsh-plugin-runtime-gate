/**
 * Host settings API and verification job controller.
 *
 * The browser page reads a status board and triggers an explicit verify. The
 * route uses DSH's authenticated web server, requires a custom header and
 * same-origin request, binds only on loopback, and accepts only package names
 * already discovered as installed in the current profile.
 */
import fs from 'node:fs'
import path from 'node:path'
import { isIP } from 'node:net'
import { buildCleanEnv } from './env.mjs'
import { CONFIG_FIELDS, findConfigConflicts, liveConfigValues, normalizeConfigPatch } from './config.mjs'
import { buildStatusBoard, isSafePackageName, resolveRuntimeArg } from './host-status.mjs'
import { packageRoot } from './version.mjs'
import { killTree, runProcess, sanitizeDiagnostic, sanitizeText } from './process.mjs'
import { resolveStateDir } from './registry.mjs'

export const API_PATH = '/runtime-gate/api'
export const CLIENT_HEADER = 'x-runtime-gate'
const MAX_BODY_BYTES = 256 * 1024
const VERIFY_TIMEOUT_MS = 300000

function safeSegment(value) {
  return String(value ?? 'unknown').replace(/[^A-Za-z0-9._@+-]/g, '_')
}

function json(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(payload))
}

function readJson(req) {
  return new Promise(resolve => {
    let size = 0
    const chunks = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) { resolve(null); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch { resolve(null) }
    })
    req.on('error', () => resolve(null))
  })
}

/** Parse the receipt that `verify --json` prints on stdout, if present. */
export function parseVerifyOutput(stdout) {
  try {
    const value = JSON.parse(String(stdout ?? '').trim())
    if (value !== null && typeof value === 'object' && value.kind === 'dsh-plugin-runtime-gate/receipt') return value
    return undefined
  } catch {
    return undefined
  }
}

/**
 * Create the per-mount controller shared by the API and read-only tool.
 * @param {{ctx:any,configNow:()=>object,env?:Record<string,string|undefined>,stateDir?:string,log?:Function,spawn?:Function,cliPath?:string,node?:{command:string,env:Record<string,string>}}} options
 */
export function createVerifyController(options) {
  const { ctx, configNow, env = process.env, log = () => {}, spawn = runProcess } = options
  const stateDir = options.stateDir ?? resolveStateDir(env)
  const cliPath = options.cliPath ?? path.join(packageRoot(), 'bin', 'dsh-plugin-runtime-gate.mjs')
  const node = options.node ?? (process.versions.electron ? { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } } : { command: process.execPath, env: {} })
  let running = null
  let child = null
  let lastRun = null
  let autoTimer = null
  let autoBusy = false
  let disposed = false

  async function getStatus() {
    const config = configNow()
    const board = await buildStatusBoard({ ctx, config, stateDir, env })
    return {
      ok: true,
      ...board,
      fields: CONFIG_FIELDS,
      runtime: {
        explicitPath: typeof config.runtimePath === 'string' ? config.runtimePath : '',
        runtimeArg: resolveRuntimeArg(ctx, config) ?? null,
        autoVerify: config.autoVerify,
      },
      running: running === null ? null : { name: running.name, startedAt: running.startedAt, reportDir: running.reportDir },
      lastRun,
    }
  }

  function configEditor() {
    const entry = ctx?.fiber?.entry
    const editor = ctx?.configEditor ?? (typeof ctx?.get === 'function' ? ctx.get('configEditor') : undefined)
    if (entry === undefined || editor === undefined || typeof editor.edit !== 'function') return undefined
    return { entry, editor }
  }

  async function saveConfig(values, base) {
    const config = configNow()
    const conflicts = findConfigConflicts(config, base)
    if (conflicts.length > 0) {
      return { ok: false, status: 409, error: 'conflict', fields: conflicts.map(item => item.key), message: 'configuration changed elsewhere; reload and try again', values: liveConfigValues(config) }
    }
    const normalized = normalizeConfigPatch(values)
    if (!normalized.ok) return { ok: false, status: 400, error: normalized.error }
    const target = configEditor()
    if (target === undefined) return { ok: false, status: 501, error: 'configEditor is unavailable in this profile; edit cordis.patch.yml directly' }
    try {
      await target.editor.edit(target.entry, current => ({ ...(current ?? {}), ...normalized.patch }))
      return { ok: true, message: 'saved ' + Object.keys(normalized.patch).length + ' setting(s)' }
    } catch (error) {
      return { ok: false, status: 400, error: 'save failed: ' + sanitizeText(error instanceof Error ? error.message : String(error), 300) }
    }
  }

  async function resetConfig() {
    const target = configEditor()
    if (target === undefined) return { ok: false, status: 501, error: 'configEditor is unavailable in this profile; edit cordis.patch.yml directly' }
    try {
      await target.editor.edit(target.entry, (_current, inherited) => ({ ...(inherited ?? {}) }))
      return { ok: true, message: 'restored inherited/default settings' }
    } catch (error) {
      return { ok: false, status: 400, error: 'reset failed: ' + sanitizeText(error instanceof Error ? error.message : String(error), 300) }
    }
  }

  async function startVerify(rawName) {
    const config = configNow()
    if (config.enabled === false) return { ok: false, status: 403, error: 'Runtime Gate is disabled in its settings' }
    if (rawName === undefined || rawName === null || typeof rawName !== 'string' || !isSafePackageName(rawName)) return { ok: false, status: 400, error: 'invalid package name' }
    if (running !== null) return { ok: false, status: 409, error: 'a verification job is already running', running: { name: running.name, startedAt: running.startedAt } }
    const board = await buildStatusBoard({ ctx, config, stateDir, env })
    const plugin = board.plugins.find(item => item.name === rawName)
    if (plugin === undefined) return { ok: false, status: 404, error: 'plugin is not installed in this profile: ' + rawName }
    if (plugin.availableForVerify !== true || typeof plugin.packageDir !== 'string') return { ok: false, status: 400, error: 'plugin files are not readable in this profile: ' + rawName }
    const runtimeArg = resolveRuntimeArg(ctx, config)
    const cleanEnv = buildCleanEnv(env).env
    const childEnv = { ...cleanEnv, ...node.env }
    const reportDir = path.join(stateDir, 'reports', safeSegment(plugin.name + '@' + (plugin.version ?? 'unknown')) + '-' + Date.now())
    const args = [cliPath, 'verify', plugin.packageDir, '--installed', '--register', '--state-dir', stateDir, '--out', reportDir, '--json']
    if (typeof runtimeArg === 'string' && runtimeArg !== '') args.push('--dsh', runtimeArg)
    const startedAt = new Date().toISOString()
    running = { name: plugin.name, startedAt, reportDir }
    const task = (async () => {
      let result
      try {
        result = await spawn(node.command, args, {
          cwd: typeof ctx?.profileContext?.cwd === 'string' ? ctx.profileContext.cwd : process.cwd(),
          env: childEnv,
          timeoutMs: VERIFY_TIMEOUT_MS,
          maxOutputBytes: 256 * 1024,
          onChild: spawned => {
            child = spawned
            if (disposed) killTree(spawned, { signal: 'SIGTERM' })
          },
        })
      } catch (error) {
        result = { ok: false, code: null, timedOut: false, stdout: '', stderr: '', error: error instanceof Error ? error.message : String(error) }
      }
      const receipt = parseVerifyOutput(result.stdout)
      let message = ''
      if (result.ok) message = receipt === undefined ? 'verification completed' : 'verification ' + receipt.verdict + ' (highest ' + receipt.highestLevel + ')'
      else if (receipt !== undefined) message = 'verification ' + receipt.verdict + ' (highest ' + receipt.highestLevel + ')'
      else message = sanitizeDiagnostic(result.timedOut ? 'verification timed out' : (result.stderr || result.error || 'verification process failed'), 400)
      lastRun = {
        name: plugin.name,
        ok: result.ok === true,
        exitCode: result.code ?? null,
        timedOut: result.timedOut === true,
        completedAt: new Date().toISOString(),
        verdict: receipt?.verdict ?? null,
        highestLevel: receipt?.highestLevel ?? null,
        reportDir,
        message,
      }
      log('verify.finished name=' + plugin.name + ' ok=' + String(result.ok) + ' exit=' + String(result.code ?? 'null'))
    })().catch(error => {
      lastRun = { name: plugin.name, ok: false, exitCode: null, timedOut: false, completedAt: new Date().toISOString(), verdict: null, highestLevel: null, reportDir, message: sanitizeDiagnostic(error instanceof Error ? error.message : String(error), 400) }
    }).finally(() => {
      if (running !== null && running.name === plugin.name) { running = null; child = null }
      if (!disposed) scheduleAutoVerify(1200)
    })
    void task
    log('verify.started name=' + plugin.name)
    return { ok: true, status: 202, job: { name: plugin.name, startedAt, reportDir } }
  }

  function cancelVerify() {
    if (running === null) return { ok: false, status: 409, error: 'no verification job is running' }
    const name = running.name
    if (child !== null) { try { killTree(child, { signal: 'SIGTERM' }) } catch {} }
    return { ok: true, message: 'cancellation requested for ' + name }
  }

  async function autoVerifyOnce() {
    if (disposed || autoBusy || running !== null) return
    const config = configNow()
    if (config.enabled === false || config.autoVerify !== 'on-stale') return
    autoBusy = true
    try {
      const board = await buildStatusBoard({ ctx, config, stateDir, env })
      const candidate = board.plugins.find(item => item.availableForVerify === true && item.receiptCount > 0 && item.status === 'stale')
      if (candidate !== undefined) {
        log('auto-verify.stale name=' + candidate.name)
        await startVerify(candidate.name)
      }
    } catch (error) {
      log('auto-verify.failed ' + sanitizeText(error instanceof Error ? error.message : String(error), 200))
    } finally {
      autoBusy = false
    }
  }

  function scheduleAutoVerify(delayMs = 2500) {
    if (disposed) return
    const config = configNow()
    if (config.enabled === false || config.autoVerify !== 'on-stale') return
    if (autoTimer !== null) clearTimeout(autoTimer)
    autoTimer = setTimeout(() => { autoTimer = null; void autoVerifyOnce() }, Math.max(0, delayMs))
    autoTimer.unref?.()
  }

  function dispose() {
    disposed = true
    if (autoTimer !== null) { clearTimeout(autoTimer); autoTimer = null }
    if (child !== null) { try { killTree(child, { signal: 'SIGTERM' }) } catch {} }
  }

  return { stateDir, getStatus, saveConfig, resetConfig, startVerify, cancelVerify, scheduleAutoVerify, dispose, autoVerifyOnce }
}

/* ---- DSH Web route admission helpers (same boundary as the sibling guard plugins) ---- */
function admissionRejection(ctx, req, peer) {
  if (typeof peer?.principal?.kind === 'string') return undefined
  return requireConnectionAuth(ctx, req)
}

function requireConnectionAuth(ctx, req) {
  const connection = typeof ctx?.get === 'function' ? ctx.get('connection') : undefined
  if (connection === undefined || typeof connection.admit !== 'function') return 401
  const headers = {}
  for (const [name, value] of Object.entries(req.headers ?? {})) headers[name] = Array.isArray(value) ? value.join(', ') : String(value ?? '')
  try {
    const request = new Request('http://dsh.invalid' + (req.url ?? '/'), { method: req.method ?? 'GET', headers })
    const admission = connection.admit(request)
    if (admission?.rejection === 403) return 403
    return admission?.peer === undefined ? 401 : undefined
  } catch {
    return 401
  }
}

function sameOrigin(req, ctx) {
  const origin = req.headers.origin
  if (typeof origin !== 'string' || origin.length === 0) return true
  try {
    const parsed = new URL(origin)
    const expectedProtocol = ctx?.get?.('webServer')?.protocol ?? 'http:'
    return parsed.host === req.headers.host && parsed.protocol === expectedProtocol
  } catch {
    return false
  }
}

export function isLoopbackHost(host) {
  const text = String(host ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (text === '') return false
  if (text === 'localhost') return true
  const zoneAt = text.indexOf('%')
  const bare = zoneAt === -1 ? text : text.slice(0, zoneAt)
  const family = isIP(bare)
  if (family === 4) return Number.parseInt(bare.split('.')[0], 10) === 127
  if (family !== 6) return false
  const bytes = ipv6Bytes(bare)
  if (bytes === undefined) return false
  if (bytes.slice(0, 10).every(byte => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff) return bytes[12] === 127
  return bytes.slice(0, 15).every(byte => byte === 0) && bytes[15] === 1
}

function ipv6Bytes(text) {
  let value = text
  const lastColon = value.lastIndexOf(':')
  const tail = lastColon === -1 ? value : value.slice(lastColon + 1)
  if (tail.includes('.')) {
    const octets = tail.split('.').map(part => Number(part))
    if (octets.length !== 4 || octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) return undefined
    value = value.slice(0, lastColon + 1) + ((octets[0] << 8) | octets[1]).toString(16) + ':' + ((octets[2] << 8) | octets[3]).toString(16)
  }
  const halves = value.split('::')
  if (halves.length > 2) return undefined
  const read = part => {
    if (part === '') return []
    const groups = []
    for (const group of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return undefined
      groups.push(Number.parseInt(group, 16))
    }
    return groups
  }
  const head = read(halves[0])
  const rest = halves.length === 2 ? read(halves[1]) : []
  if (head === undefined || rest === undefined) return undefined
  const total = head.length + rest.length
  if (halves.length === 1 ? total !== 8 : total > 7) return undefined
  const groups = [...head, ...new Array(8 - total).fill(0), ...rest]
  const bytes = new Uint8Array(16)
  groups.forEach((group, index) => { bytes[index * 2] = group >> 8; bytes[index * 2 + 1] = group & 0xff })
  return bytes
}

export function createApiHandler({ ctx, controller, log = () => {} }) {
  return async (req, res, peer) => {
    try {
      const rejection = admissionRejection(ctx, req, peer)
      if (rejection !== undefined) return json(res, rejection, { ok: false, error: 'dsh web authentication required' })
      if (!sameOrigin(req, ctx)) return json(res, 403, { ok: false, error: 'forbidden origin' })
      if (req.headers[CLIENT_HEADER] !== '1') return json(res, 403, { ok: false, error: 'missing client header' })
      if (req.method === 'GET') {
        const status = await controller.getStatus()
        return json(res, 200, status)
      }
      if (req.method === 'POST') {
        const body = await readJson(req)
        if (body === null || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { ok: false, error: 'invalid JSON body' })
        if (body.action === 'save-config') {
          const result = await controller.saveConfig(body.values, body.base)
          return json(res, result.status ?? (result.ok ? 200 : 400), result)
        }
        if (body.action === 'reset-config') {
          const result = await controller.resetConfig()
          return json(res, result.status ?? (result.ok ? 200 : 400), result)
        }
        if (body.action === 'verify') {
          const result = await controller.startVerify(body.name)
          return json(res, result.status ?? (result.ok ? 202 : 400), result)
        }
        if (body.action === 'cancel') {
          const result = controller.cancelVerify()
          return json(res, result.status ?? (result.ok ? 200 : 400), result)
        }
        return json(res, 400, { ok: false, error: 'unknown action' })
      }
      return json(res, 405, { ok: false, error: 'method not allowed' })
    } catch (error) {
      log('settings-api.error ' + sanitizeText(error instanceof Error ? error.message : String(error), 200))
      return json(res, 500, { ok: false, error: 'internal error' })
    }
  }
}

export function registerSettingsWeb(ctx, { controller, log = () => {} }) {
  if (typeof ctx?.inject !== 'function') return
  try {
    ctx.inject(['webServer', 'connection'], sub => {
      try {
        if (!isLoopbackHost(sub.webServer.host)) {
          log('settings-web.skip reason=non-loopback-host host=' + String(sub.webServer.host))
          return
        }
        const handler = createApiHandler({ ctx, controller, log })
        sub.effect(() => sub.webServer.register({ kind: 'exact', path: API_PATH, handler, auth: 'required' }), 'runtime-gate: settings api')
        log('settings-web.registered path=' + API_PATH)
      } catch (error) {
        log('settings-web.register-failed ' + sanitizeText(error instanceof Error ? error.message : String(error), 200))
      }
    })
  } catch (error) {
    log('settings-web.inject-failed ' + sanitizeText(error instanceof Error ? error.message : String(error), 200))
  }
}

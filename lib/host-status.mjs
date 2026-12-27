/** Read-only status board for the Host settings page and read-only tool. */
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULTS, liveConfigValues } from './config.mjs'
import { packageVersion, PACKAGE_NAME } from './version.mjs'
import { statusForPlugin, resolveStateDir, readRegistry } from './registry.mjs'

export const HOST_SKIP_PACKAGES = new Set([PACKAGE_NAME, 'dsh-runtime-gate-probe'])

const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i

export function isSafePackageName(name) {
  return typeof name === 'string' && name.length <= 214 && PACKAGE_NAME_RE.test(name)
}

function readJson(file) {
  let text = fs.readFileSync(file, 'utf8')
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  return JSON.parse(text)
}

/** Read a Cordis service/context value without tripping the un-injected get trap. */
function contextValue(ctx, name) {
  if (typeof ctx?.get === 'function') {
    try {
      const value = ctx.get(name)
      if (value !== undefined) return value
    } catch { /* fall back to a safe property read for legacy hosts/tests */ }
  }
  try {
    return ctx?.[name]
  } catch {
    return undefined
  }
}

/** Read the running DSH version from profileContext.installAnchor when available. */
export function readDshVersion(ctx, env = process.env) {
  const anchor = contextValue(ctx, 'profileContext')?.installAnchor
  if (typeof anchor === 'string' && anchor !== '') {
    try {
      const manifest = readJson(anchor)
      if (typeof manifest?.version === 'string' && manifest.version !== '') return manifest.version
    } catch {
      /* fall through to env */
    }
  }
  const fromEnv = env?.DSH_RUNTIME_GATE_DSH_VERSION
  return typeof fromEnv === 'string' && fromEnv.trim() !== '' ? fromEnv.trim() : undefined
}

/** Argument passed to the CLI's --dsh option when the Host triggers verification. */
export function resolveRuntimeArg(ctx, config) {
  if (typeof config?.runtimePath === 'string' && config.runtimePath.trim() !== '') return config.runtimePath.trim()
  const anchor = contextValue(ctx, 'profileContext')?.installAnchor
  if (typeof anchor === 'string' && anchor !== '') return anchor
  return undefined
}

function packageDirFor(profileDir, name) {
  if (typeof profileDir !== 'string' || profileDir === '' || !isSafePackageName(name)) return undefined
  return path.join(profileDir, 'node_modules', ...name.split('/'))
}

function activeLoaderNames(ctx) {
  const active = new Set()
  try {
    const loader = contextValue(ctx, 'loader')
    if (loader !== undefined && typeof loader.entries === 'function') {
      for (const entry of loader.entries()) {
        if (entry?.disabled === true) continue
        if (entry?.fiber?.state !== 2) continue
        const name = entry?.options?.name
        if (typeof name === 'string') active.add(name)
      }
    }
  } catch {
    /* optional projection */
  }
  return active
}

/**
 * Discover installed third-party plugins from pluginManager bundles, profile dependencies
 * and the live Loader projection. Never accepts package names from the browser.
 */
export async function discoverInstalledPlugins({ ctx, profileDir }) {
  const names = new Set()
  let bundles = []
  try {
    const manager = contextValue(ctx, 'pluginManager')
    if (manager !== undefined && typeof manager.listBundles === 'function') {
      const listed = await manager.listBundles()
      if (Array.isArray(listed)) bundles = listed
    }
  } catch {
    /* pluginManager is optional */
  }
  const bundleByName = new Map()
  for (const bundle of bundles) {
    if (typeof bundle?.name !== 'string' || !isSafePackageName(bundle.name)) continue
    bundleByName.set(bundle.name, bundle)
    if (bundle.installed !== false) names.add(bundle.name)
  }
  let dependencies = {}
  if (typeof profileDir === 'string' && profileDir !== '') {
    try {
      const manifest = readJson(path.join(profileDir, 'package.json'))
      if (manifest?.dependencies !== null && typeof manifest?.dependencies === 'object') dependencies = manifest.dependencies
    } catch {}
  }
  for (const name of Object.keys(dependencies)) {
    if (isSafePackageName(name)) names.add(name)
  }
  try {
    const loader = contextValue(ctx, 'loader')
    if (loader !== undefined && typeof loader.entries === 'function') {
      for (const entry of loader.entries()) {
        const name = entry?.options?.name
        if (typeof name === 'string' && isSafePackageName(name) && !name.startsWith('@deepseek-ai/')) names.add(name)
      }
    }
  } catch {}
  const active = activeLoaderNames(ctx)
  const plugins = []
  for (const name of names) {
    if (name.startsWith('@deepseek-ai/') || HOST_SKIP_PACKAGES.has(name)) continue
    const bundle = bundleByName.get(name)
    const packageDir = packageDirFor(profileDir, name)
    let manifest
    let manifestError
    if (packageDir !== undefined) {
      try { manifest = readJson(path.join(packageDir, 'package.json')) } catch (error) { manifestError = error instanceof Error ? error.message : String(error) }
    }
    const version = typeof manifest?.version === 'string' ? manifest.version : (typeof bundle?.version === 'string' ? bundle.version : null)
    const kinds = []
    if (manifest?.dsh?.bundle !== undefined || bundle !== undefined) kinds.push('bundle')
    if (manifest?.dsh?.client !== undefined) kinds.push('client')
    if (kinds.length === 0) kinds.push('plain')
    const activeEntry = [...active].some(entryName => entryName === name || entryName.startsWith(name + '/'))
    plugins.push({
      name,
      version,
      kinds,
      installed: bundle?.installed ?? Object.hasOwn(dependencies, name),
      enabled: bundle?.enabled ?? activeEntry,
      active: activeEntry,
      packageDir: packageDir ?? null,
      availableForVerify: manifestError === undefined && manifest !== undefined && packageDir !== undefined,
      manifestError: manifestError === undefined ? null : 'cannot read installed package.json',
    })
  }
  plugins.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  return plugins
}

export function countStatuses(plugins) {
  const counts = { verified: 0, bootOnly: 0, stale: 0, aged: 0, failed: 0, inconclusive: 0, unverified: 0 }
  for (const plugin of plugins) {
    const state = typeof plugin.status === 'string' ? plugin.status : (plugin.status?.state ?? 'unverified')
    if (state === 'verified-scenarios' || state === 'verified-loop') counts.verified += 1
    else if (state === 'boot-only') counts.bootOnly += 1
    else if (state === 'stale') counts.stale += 1
    else if (state === 'aged') counts.aged += 1
    else if (state === 'failed') counts.failed += 1
    else if (state === 'inconclusive') counts.inconclusive += 1
    else counts.unverified += 1
  }
  return counts
}

export async function buildStatusBoard({ ctx, config, stateDir, env = process.env, now = Date.now() }) {
  const profileDir = contextValue(ctx, 'profileContext')?.dir
  const currentDshVersion = readDshVersion(ctx, env)
  const installed = await discoverInstalledPlugins({ ctx, profileDir })
  const normalized = liveConfigValues(config ?? DEFAULTS)
  const registry = readRegistry(stateDir)
  const plugins = installed.map(plugin => {
    const status = statusForPlugin(stateDir, plugin.name, {
      currentDshVersion,
      installedVersion: plugin.version ?? undefined,
      platform: process.platform,
      arch: process.arch,
      maxAgeDays: normalized.maxAgeDays,
      now,
    })
    return { ...plugin, status: status.state, reasons: status.reasons, ageDays: status.ageDays, latest: status.latest, receiptCount: status.receiptCount }
  })
  return {
    version: packageVersion(),
    currentDshVersion: currentDshVersion ?? null,
    config: normalized,
    defaults: { ...DEFAULTS },
    plugins,
    summary: countStatuses(plugins),
    registry: { path: path.join(stateDir, 'registry.json'), receiptCount: registry.receipts.length, warnings: registry.warnings },
  }
}

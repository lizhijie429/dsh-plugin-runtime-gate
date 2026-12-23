/**
 * dsh-plugin-runtime-gate Host entry.
 *
 * Mounts the local verification board and its protected settings API, exposes a
 * read-only runtime_gate tool, and optionally schedules re-verification of
 * plugins that already have a receipt and became stale (config autoVerify=on-stale).
 *
 * The plugin never installs, enables or removes plugins and never edits the user
 * profile; explicit verification runs the CLI in a temporary DSH home only.
 */
import { normalizeConfig } from './lib/config.mjs'
import { Config, currentConfigValue } from './lib/schema.mjs'
import { createVerifyController, registerSettingsWeb } from './lib/settings-api.mjs'
import { registerRuntimeGateTool } from './lib/tool.mjs'

/** Cordis plugin name (bundle row id is runtime-gate). */
export const name = 'runtime-gate'

/** Host config schema: exposed for loader validation and settings projection. */
export { Config }

/** No required services: the plugin mounts in web, desktop and headless profiles. */
export const inject = []

function resolveLogger(ctx) {
  try {
    return ctx?.logger ?? (typeof ctx?.get === 'function' ? ctx.get('logger') : undefined)
  } catch {
    return undefined
  }
}

/**
 * Mount the Runtime Gate host half.
 * @param {any} ctx
 * @param {unknown} rawConfig
 */
export function apply(ctx, rawConfig) {
  const logger = resolveLogger(ctx)
  const log = message => {
    try {
      const method = logger && typeof logger.info === 'function' ? logger.info : undefined
      method?.call(logger, '[runtime-gate] ' + message)
    } catch {
      /* logging must never break mounting */
    }
  }
  const configNow = () => normalizeConfig(currentConfigValue(rawConfig))
  try {
    for (const warning of configNow().warnings) log('config.warning ' + warning)
  } catch {
    /* keep mounting */
  }

  const controller = createVerifyController({ ctx, configNow, log })
  registerSettingsWeb(ctx, { controller, log })
  registerRuntimeGateTool(ctx, controller, log)

  try {
    if (typeof ctx?.on === 'function') {
      ctx.on('plugin-manager/changed', () => controller.scheduleAutoVerify(1500))
    }
  } catch {
    /* plugin-manager is optional */
  }
  try {
    if (typeof ctx?.on === 'function') {
      // A volatile config edit from the settings page (for example switching
      // autoVerify to on-stale) should re-arm scheduling without a remount.
      ctx.on('loader/volatile-update', () => {
        try { for (const warning of configNow().warnings) log('config.warning ' + warning) } catch { /* diagnostics only */ }
        controller.scheduleAutoVerify(1500)
      })
    }
  } catch {
    /* older loaders may not dispatch the event */
  }
  try {
    if (typeof ctx?.effect === 'function') {
      ctx.effect(() => () => controller.dispose(), 'runtime-gate: verification controller')
    }
  } catch {
    /* Cordis always provides effect; keep the controller alive otherwise */
  }

  const config = configNow()
  if (config.enabled !== false && config.autoVerify === 'on-stale') {
    controller.scheduleAutoVerify(2500)
  }
}

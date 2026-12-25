/** Host Config schema for DSH loader validation and settings projection. */
import z from '../vendor/schemastery/index.mjs'
import { DEFAULTS, currentConfigValue } from './config.mjs'

const anyDefault = value => z.any().default(value)

/** Root schema is volatile so saved settings apply without remounting the plugin. */
export const Config = z
  .object({
    enabled: anyDefault(DEFAULTS.enabled),
    showInSettings: anyDefault(DEFAULTS.showInSettings),
    maxAgeDays: anyDefault(DEFAULTS.maxAgeDays),
    autoVerify: anyDefault(DEFAULTS.autoVerify),
    runtimePath: anyDefault(DEFAULTS.runtimePath),
    keepHistory: anyDefault(DEFAULTS.keepHistory),
  })
  .volatile()

export { currentConfigValue }


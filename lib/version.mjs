import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

export const PACKAGE_NAME = 'dsh-plugin-runtime-gate'
export const BUNDLE_ID = 'runtime-gate'
export const PROBE_PACKAGE_NAME = 'dsh-runtime-gate-probe'
export const PROBE_ID = 'runtime-gate-probe'

let cachedManifest

/** Read this package's own package.json without relying on the caller's cwd. */
export function readOwnManifest() {
  if (cachedManifest !== undefined) return cachedManifest
  cachedManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  return cachedManifest
}

export function packageVersion() {
  try {
    return String(readOwnManifest().version ?? '0.0.0')
  } catch {
    return '0.0.0'
  }
}

export function packageRoot() {
  return ROOT
}

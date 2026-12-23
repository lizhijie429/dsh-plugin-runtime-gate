/** Build the internal probe package tarball placed in the temporary profile. */
import fs from 'node:fs'
import path from 'node:path'
import { createTarGz } from './tar.mjs'
import { PROBE_PACKAGE_NAME, packageVersion } from './version.mjs'

const HERE = import.meta.dirname

export function createProbeTarball() {
  const source = fs.readFileSync(path.join(HERE, 'probe.mjs'))
  const manifest = {
    name: PROBE_PACKAGE_NAME,
    version: packageVersion(),
    private: true,
    type: 'module',
    main: 'index.mjs',
  }
  return createTarGz([
    { path: 'package/package.json', data: JSON.stringify(manifest, null, 2) + '\n' },
    { path: 'package/index.mjs', data: source },
  ])
}

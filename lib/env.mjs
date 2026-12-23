/**
 * Clean environment for plugin-under-test runs.
 * The allowlist is deliberately positive: anything token/key/secret-like and all
 * CI-injected variables are dropped, then only our loopback mock credentials are added.
 */

const ALLOWED = new Set([
  'path', 'home', 'tmpdir', 'temp', 'tmp', 'lang', 'lc_all', 'lc_ctype', 'tz', 'no_color', 'force_color',
  'userprofile', 'username', 'homedrive', 'homepath', 'systemroot', 'systemdrive', 'windir', 'comspec', 'pathext',
  'appdata', 'localappdata', 'programdata', 'programfiles', 'programfiles(x86)', 'programw6432',
  'number_of_processors', 'processor_architecture', 'os', 'sessionname',
  'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy', 'node_extra_ca_certs',
  'npm_config_registry', 'npm_config_cache', 'npm_config_store_dir', 'pnpm_home', 'xdg_cache_home',
  'xdg_data_home', 'xdg_config_home', 'xdg_state_home', 'shell', 'term',
  'dsh_runtime_path', 'dsh_install_dir', 'dsh_desktop_exe', 'dsh_node_executable',
])

const SECRET_LIKE = /(?:TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|PRIVATE|AUTH|COOKIE|SESSION)/i
const CI_INJECTED = /^(?:ACTIONS_|GITHUB_|RUNNER_|BUILDKITE_|GITLAB_CI|CIRCLECI|TRAVIS_|JENKINS_)/i

const UNEXPANDED_ENV = /%[A-Za-z_][A-Za-z0-9_()]*%/

function hasUnexpanded(value) { return typeof value === 'string' && UNEXPANDED_ENV.test(value) }

function findEnvKey(env, name) {
  const target = name.toLowerCase()
  return Object.keys(env).find(key => key.toLowerCase() === target)
}

function readEnv(env, name) {
  const key = findEnvKey(env, name)
  return key === undefined ? undefined : env[key]
}

function writeEnv(env, name, value) {
  const key = findEnvKey(env, name) ?? name
  env[key] = value
}

function isAbsoluteExpandedPath(value) {
  return typeof value === 'string' && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(value) && !hasUnexpanded(value)
}

/**
 * Normalize the Windows system-root variables before spawning DSH, npm, pnpm or
 * a plugin-under-test. A parent environment can be stripped (no SystemDrive /
 * ProgramData) or carry raw REG_EXPAND_SZ values such as
 * `%SystemDrive%\\ProgramData`. Windows PowerShell/CLR then resolves its
 * compatibility cache relative to the child cwd and leaves a literal
 * `%SystemDrive%\\ProgramData\\Microsoft\\Windows\\Caches` directory in the
 * workspace. Deriving/expanding these roots keeps cache and temp paths absolute.
 *
 * @param {Record<string,string>} env
 * @returns {Record<string,string>} the same object, normalized in place
 */
export function normalizeWindowsEnv(env) {
  if (env === null || typeof env !== 'object') return env
  const rootCandidates = [readEnv(env, 'SystemRoot'), readEnv(env, 'windir')]
  let systemRoot = rootCandidates.find(isAbsoluteExpandedPath)
  if (systemRoot === undefined) systemRoot = 'C:\\Windows'
  systemRoot = systemRoot.replace(/[\\/]+$/, '')
  let systemDrive = readEnv(env, 'SystemDrive')
  if (!/^[A-Za-z]:$/.test(typeof systemDrive === 'string' ? systemDrive : '')) {
    systemDrive = /^([A-Za-z]:)[\\/]/.exec(systemRoot)?.[1] ?? 'C:'
  }
  const known = { systemroot: systemRoot, windir: systemRoot, systemdrive: systemDrive }
  let programData = readEnv(env, 'ProgramData')
  if (typeof programData === 'string') {
    programData = programData.replace(/%([A-Za-z_][A-Za-z0-9_()]*)%/g, (match, name) => known[name.toLowerCase()] ?? match)
  }
  if (!isAbsoluteExpandedPath(programData)) programData = systemDrive + '\\ProgramData'
  known.programdata = programData
  writeEnv(env, 'SystemRoot', systemRoot)
  writeEnv(env, 'windir', systemRoot)
  writeEnv(env, 'SystemDrive', systemDrive)
  writeEnv(env, 'ProgramData', programData)

  // Expand simple %VAR% references (including TEMP/APPDATA/ProgramFiles) with
  // up to four passes so references to variables expanded in a prior pass work.
  for (let pass = 0; pass < 4; pass += 1) {
    let changed = false
    for (const [key, value] of Object.entries(env)) {
      if (typeof value !== 'string' || !hasUnexpanded(value)) continue
      if (key.toLowerCase() === 'systemdrive') continue
      const next = value.replace(/%([A-Za-z_][A-Za-z0-9_()]*)%/g, (match, name) => {
        const lower = name.toLowerCase()
        if (Object.hasOwn(known, lower)) return known[lower]
        const hit = readEnv(env, name)
        return typeof hit === 'string' && !hasUnexpanded(hit) ? hit : match
      })
      if (next !== value) { env[key] = next; changed = true }
    }
    if (!changed) break
  }

  // Never pass an unresolved cache/temp variable to a Windows helper: drop it
  // rather than letting CLR/PowerShell treat the literal path as cwd-relative.
  for (const name of ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'TEMP', 'TMP']) {
    const key = findEnvKey(env, name)
    if (key !== undefined && hasUnexpanded(env[key])) delete env[key]
  }
  for (const [name, fallback] of [
    ['ProgramFiles', systemDrive + '\\Program Files'],
    ['ProgramFiles(x86)', systemDrive + '\\Program Files (x86)'],
    ['ProgramW6432', systemDrive + '\\Program Files'],
  ]) {
    const key = findEnvKey(env, name)
    if (key !== undefined && hasUnexpanded(env[key])) env[key] = fallback
  }
  if (!isAbsoluteExpandedPath(readEnv(env, 'ComSpec'))) writeEnv(env, 'ComSpec', systemRoot + '\\System32\\cmd.exe')
  if (typeof readEnv(env, 'PATHEXT') !== 'string' || readEnv(env, 'PATHEXT') === '') writeEnv(env, 'PATHEXT', '.COM;.EXE;.BAT;.CMD')
  return env
}

/**
 * Build an allowlisted environment copy.
 * @param {Record<string,string|undefined>} [source]
 * @param {{extra?:Record<string,string|undefined>}} [options]
 * @returns {{env:Record<string,string>, passed:string[], dropped:string[]}}
 */
export function buildCleanEnv(source = process.env, { extra = {} } = {}) {
  const env = {}
  const passed = []
  const dropped = []
  for (const [name, value] of Object.entries(source ?? {})) {
    if (typeof value !== 'string') continue
    const lower = name.toLowerCase()
    if (CI_INJECTED.test(name) || SECRET_LIKE.test(name) || !ALLOWED.has(lower)) {
      dropped.push(name)
      continue
    }
    env[name] = value
    passed.push(name)
  }
  env.DSH_TELEMETRY_DISABLED = '1'
  env.NO_COLOR = '1'
  env.FORCE_COLOR = '0'
  for (const [name, value] of Object.entries(extra ?? {})) {
    if (value === undefined) continue
    env[name] = String(value)
  }
  if (process.platform === 'win32') normalizeWindowsEnv(env)
  return { env, passed, dropped }
}

/** Prepend directories to PATH (preserving Windows Path casing if present). */
export function prependPath(env, directories) {
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') ?? (process.platform === 'win32' ? 'Path' : 'PATH')
  const current = env[pathKey] ?? ''
  const delimiter = process.platform === 'win32' ? ';' : ':'
  const parts = current.split(delimiter).filter(Boolean)
  const seen = new Set(parts.map(part => process.platform === 'win32' ? part.toLowerCase() : part))
  const additions = []
  for (const directory of directories) {
    if (typeof directory !== 'string' || directory === '') continue
    const key = process.platform === 'win32' ? directory.toLowerCase() : directory
    if (seen.has(key)) continue
    seen.add(key)
    additions.push(directory)
  }
  if (additions.length === 0) return env
  env[pathKey] = [...additions, ...parts].join(delimiter)
  return env
}

/** Read one env variable case-insensitively (Windows). */
export function envGet(env, name) {
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(env ?? {})) {
    if (key.toLowerCase() === target) return value
  }
  return undefined
}

export { ALLOWED, SECRET_LIKE, CI_INJECTED }

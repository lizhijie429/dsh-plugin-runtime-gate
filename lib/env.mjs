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

/** Command-line interface for dsh-plugin-runtime-gate. */
import fs from 'node:fs'
import path from 'node:path'
import { packageVersion } from './version.mjs'
import { verifyPlugin } from './verify.mjs'
import { resolveRuntime, describeRuntime } from './runtime.mjs'
import { collectReceiptsFromPaths } from './registry.mjs'
import { buildMatrix, matrixToMarkdown } from './receipt.mjs'
import { renderReceiptMarkdown } from './report.mjs'
import { writeCellReceipts, writeMatrixFiles, writeReceiptFiles } from './matrix.mjs'
import { sanitizeText } from './process.mjs'

export class UsageError extends Error {
  constructor(message) {
    super(message)
    this.name = 'UsageError'
  }
}

const VALUE_OPTIONS = new Set(['dsh', 'config', 'out', 'timeout', 'install-timeout', 'state-dir', 'keep-history', 'merge', 'from', 'with', 'expect-tarball-sha512', 'expect-files-sha256', 'expect-git-head', 'host-services', 'allow-build', 'ignore-build', 'strict-dep-builds', 'pnpm-store'])
const BOOLEAN_OPTIONS = new Set(['json', 'full', 'installed', 'ignore-scripts', 'keep-temp', 'register', 'quiet', 'help', 'version', 'allow-version', 'advisory', 'prefer-offline', 'offline'])

export function parseArgs(argv) {
  const options = {}
  const positionals = []
  let command
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h') { options.help = true; continue }
    if (arg === '-V') { options.version = true; continue }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq)
      if (VALUE_OPTIONS.has(name)) {
        const value = eq === -1 ? argv[++i] : arg.slice(eq + 1)
        if (value === undefined || value === '') throw new UsageError('option --' + name + ' requires a value')
        if (!Array.isArray(options[name])) options[name] = []
        options[name].push(value)
        continue
      }
      if (BOOLEAN_OPTIONS.has(name)) {
        if (eq !== -1) throw new UsageError('option --' + name + ' does not take a value')
        options[name] = true
        continue
      }
      throw new UsageError('unknown option --' + name)
    }
    if (arg.startsWith('-') && arg !== '-') throw new UsageError('unknown option ' + arg)
    if (command === undefined) command = arg
    else positionals.push(arg)
  }
  return { command, positionals, options }
}

export function helpText() {
  return [
    'dsh-plugin-runtime-gate ' + packageVersion(),
    '',
    'Usage: dsh-plugin-runtime-gate <command> [options]',
    '',
    'Commands:',
    '  verify [plugin]    Pack/read one plugin and verify it in an isolated headless DSH profile',
    '  matrix [plugin]    Verify across DSH runtimes and/or merge receipts into a compatibility matrix',
    '  runtime            Show the resolved DSH runtime',
    '  help               Show this help',
    '',
    'Options (verify / matrix):',
    '  --dsh <spec>          DSH package dir, lib/bin.js, package.json, DeepSeek Harness exe, or version (repeatable for matrix)',
    '  --config <file>       L4 scenario config (default: plugin config on disk or inside the input tarball)',
    '  --out <dir>           Write receipt.json + summary.md, or matrix.json + matrix.md + receipts/',
    '  --json                Print machine-readable JSON to stdout (progress goes to stderr)',
    '  --full                Include L5 clean-uninstall check',
    '  --allow-version       Grant DSH exact-version exemption only inside the temporary profile',
    '  --from <path>         Previous artifact to install first for upgrade verification',
    '  --with <path>         Companion plugin artifact to install alongside the target (repeatable)',
    '  --expect-tarball-sha512 <sri>   Fail at L0 unless the packed tarball matches this SHA-512 SRI',
    '  --expect-files-sha256 <digest>  Fail at L0 unless packed files match this SHA-256 digest',
    '  --expect-git-head <commit>      Fail at L0 unless directory input is at this Git commit',
    '  --installed           Treat a plugin directory as an installed package (direct pack, no npm lifecycle scripts)',
    '  --ignore-scripts      Do not run npm pack lifecycle scripts for a local directory',
    '  --keep-temp           Keep the temporary DSH_HOME/workspace for inspection',
    '  --timeout <seconds>   Per-command timeout (default 180)',
    '  --install-timeout <seconds>  Timeout for dsh plugin add/remove operations (default: --timeout)',
    '  --host-services <none|web>   Compose real web host providers (webServer/connection/workspaceFiles) in the temp headless profile',
    '  --strict-dep-builds <true|false>  Set pnpm strictDepBuilds in the temporary profile',
    '  --allow-build <pkg>   Let pnpm run this package build script in the temp profile (repeatable)',
    '  --ignore-build <pkg>  Explicitly ignore this package build script in the temp profile (repeatable)',
    '  --pnpm-store <dir>    Reuse an explicit pnpm store directory for dependency installs',
    '  --prefer-offline      Prefer cached pnpm metadata/content before using the registry',
    '  --offline             Make pnpm installs offline-only and fail fast on cache misses',
    '  --register            Store the receipt in $DSH_HOME/runtime-gate/registry.json',
    '  --state-dir <dir>     Override the registry state directory',
    '  --keep-history <n>    Registry receipt cap (default 50)',
    '  --merge <path>        (matrix) Merge receipts from existing files/directories; repeatable',
    '  --quiet               Suppress human summary output',
    '  --advisory            Exit 0 for a produced fail/inconclusive verification result or matrix; packaging/setup errors still exit 2',
    '',
    'Exit codes: 0 pass, 1 verification failed, 2 usage/runtime/setup error, 3 inconclusive.',
    'With --advisory: 0 for produced fail/inconclusive verification results; packaging/usage/runtime/setup errors remain 2.',
    '',
  ].join('\n')
}

function first(options, name) {
  const value = options[name]
  return Array.isArray(value) ? value[0] : undefined
}

function parsePositiveInteger(value, name, { min = 1, max = 3600, fallback } = {}) {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || n > max) throw new UsageError('option --' + name + ' must be an integer from ' + min + ' to ' + max)
  return n
}

function installEnvironmentOptions(options) {
  const hostServices = first(options, 'host-services')
  if (hostServices !== undefined && !/^(?:none|web)$/i.test(hostServices)) {
    throw new UsageError('option --host-services must be none or web')
  }
  const strictDepBuilds = first(options, 'strict-dep-builds')
  if (strictDepBuilds !== undefined && !/^(?:true|false)$/i.test(strictDepBuilds)) {
    throw new UsageError('option --strict-dep-builds must be true or false')
  }
  const installTimeoutSec = parsePositiveInteger(first(options, 'install-timeout'), 'install-timeout', { min: 1, max: 7200 })
  return {
    ...(hostServices === undefined ? {} : { hostServices: hostServices.toLowerCase() }),
    ...(Array.isArray(options['allow-build']) ? { allowBuild: options['allow-build'] } : {}),
    ...(Array.isArray(options['ignore-build']) ? { ignoreBuild: options['ignore-build'] } : {}),
    ...(strictDepBuilds === undefined ? {} : { strictDepBuilds: strictDepBuilds === 'true' }),
    ...(installTimeoutSec === undefined ? {} : { installTimeoutMs: installTimeoutSec * 1000 }),
    ...(options['prefer-offline'] === true ? { preferOffline: true } : {}),
    ...(options.offline === true ? { offline: true } : {}),
    ...(first(options, 'pnpm-store') === undefined ? {} : { pnpmStore: first(options, 'pnpm-store') }),
  }
}

function verdictToExit(verdict) {
  return verdict === 'pass' ? 0 : verdict === 'inconclusive' ? 3 : 1
}

function packagingSetupFailure(receipt) {
  const checks = Array.isArray(receipt?.checks) ? receipt.checks : []
  return checks.some(check => check?.status === 'fail' && (
    check.id === 'L0.pack' ||
    check.code === 'upgrade-from-pack-failed' ||
    check.code === 'companion-pack-failed'
  ))
}

function advisoryExitCode(code, options, log, verdict, { setupFailure = false } = {}) {
  if (options.advisory === true && code !== 0) {
    if (setupFailure) {
      log('advisory mode: packaging/setup failure, exiting 2')
      return 2
    }
    log('advisory mode: verdict=' + verdict + ', exiting 0')
    return 0
  }
  return code
}

function matrixVerdict(receipts) {
  if (receipts.length === 0) return 'inconclusive'
  if (receipts.some(receipt => receipt.verdict === 'fail')) return 'fail'
  if (receipts.some(receipt => receipt.verdict === 'inconclusive')) return 'inconclusive'
  return 'pass'
}

function createLogger(options, stderr = process.stderr) {
  if (options.quiet === true) return () => {}
  return message => { try { stderr.write('[runtime-gate] ' + message + '\n') } catch {} }
}

async function runVerify(parsed, io) {
  const { positionals, options } = parsed
  if (positionals.length > 1) throw new UsageError('verify accepts at most one plugin path')
  if ((options.dsh?.length ?? 0) > 1) throw new UsageError('verify accepts one --dsh; use matrix for multiple runtimes')
  for (const name of ['from', 'expect-tarball-sha512', 'expect-files-sha256', 'expect-git-head']) {
    if ((options[name]?.length ?? 0) > 1) throw new UsageError('option --' + name + ' may be specified only once')
  }
  const input = positionals[0] ?? '.'
  const timeoutSec = parsePositiveInteger(first(options, 'timeout'), 'timeout', { fallback: 180 })
  const keepHistory = parsePositiveInteger(first(options, 'keep-history'), 'keep-history', { min: 1, max: 500, fallback: 50 })
  const log = createLogger(options, io.stderr)
  const result = await verifyPlugin({
    input,
    dsh: first(options, 'dsh'),
    configPath: first(options, 'config'),
    cwd: io.cwd,
    env: io.env,
    installed: options.installed === true,
    ignoreScripts: options['ignore-scripts'] === true,
    full: options.full === true,
    keepTemp: options['keep-temp'] === true,
    timeoutMs: timeoutSec * 1000,
    register: options.register === true,
    stateDir: first(options, 'state-dir'),
    keepHistory,
    tempParent: io.tempParent,
    allowVersion: options['allow-version'] === true,
    upgradeFrom: first(options, 'from'),
    companions: Array.isArray(options.with) ? options.with : [],
    expectTarballSha512: first(options, 'expect-tarball-sha512'),
    expectFilesSha256: first(options, 'expect-files-sha256'),
    expectGitHead: first(options, 'expect-git-head'),
    ...installEnvironmentOptions(options),
    log,
  })
  const outDir = first(options, 'out')
  let written
  if (outDir !== undefined) written = writeReceiptFiles(outDir, result.receipt)
  if (result.artifacts.keptTempDir !== null) log('temporary directory kept at ' + result.artifacts.keptTempDir)
  if (result.registration?.error !== undefined) log('warning: could not update registry: ' + result.registration.error)
  if (options.json === true) {
    io.stdout.write(JSON.stringify(result.receipt, null, 2) + '\n')
  } else if (options.quiet !== true) {
    io.stdout.write(renderReceiptMarkdown(result.receipt))
    if (written !== undefined) io.stdout.write('\nWrote ' + written.receiptPath + ' and ' + written.summaryPath + '\n')
  }
  return advisoryExitCode(verdictToExit(result.receipt.verdict), options, log, result.receipt.verdict, { setupFailure: packagingSetupFailure(result.receipt) })
}

async function runMatrix(parsed, io) {
  const { positionals, options } = parsed
  if (positionals.length > 1) throw new UsageError('matrix accepts at most one plugin path')
  for (const name of ['from', 'expect-tarball-sha512', 'expect-files-sha256', 'expect-git-head']) {
    if ((options[name]?.length ?? 0) > 1) throw new UsageError('option --' + name + ' may be specified only once')
  }
  const input = positionals[0]
  const mergePaths = Array.isArray(options.merge) ? options.merge : []
  if (input === undefined && mergePaths.length === 0) throw new UsageError('matrix needs a plugin path or at least one --merge <path>')
  const contextCwd = io.cwd ?? process.cwd()
  const resolvedMergePaths = mergePaths.map(entry => path.resolve(contextCwd, entry))
  for (const mergePath of resolvedMergePaths) {
    let stat
    try { stat = fs.statSync(mergePath) } catch { throw new UsageError('--merge path does not exist: ' + mergePath) }
    if (!stat.isFile() && !stat.isDirectory()) throw new UsageError('--merge path must be a file or directory: ' + mergePath)
  }
  const timeoutSec = parsePositiveInteger(first(options, 'timeout'), 'timeout', { fallback: 180 })
  const keepHistory = parsePositiveInteger(first(options, 'keep-history'), 'keep-history', { min: 1, max: 500, fallback: 50 })
  const log = createLogger(options, io.stderr)
  const outDir = first(options, 'out')
  const receipts = []
  const matrixWarnings = []
  if (resolvedMergePaths.length > 0) {
    const collected = collectReceiptsFromPaths(resolvedMergePaths)
    receipts.push(...collected.receipts)
    matrixWarnings.push(...collected.warnings)
    for (const warning of collected.warnings) log('warning: ' + warning)
  }
  let newReceipts = []
  if (input !== undefined) {
    let pluginDir
    try { if (fs.statSync(path.resolve(input)).isDirectory()) pluginDir = path.resolve(input) } catch {}
    const dshSpecs = Array.isArray(options.dsh) ? options.dsh : []
    const runtimes = []
    if (dshSpecs.length === 0) {
      runtimes.push(await resolveRuntime({ cwd: io.cwd, pluginDir, env: io.env }))
    } else {
      for (const spec of dshSpecs) runtimes.push(await resolveRuntime({ dsh: spec, cwd: io.cwd, pluginDir, env: io.env }))
    }
    const seen = new Set()
    for (const runtime of runtimes) {
      const key = runtime.kind + '|' + runtime.command + '|' + runtime.argsPrefix.join(' ').toLowerCase() + '|' + runtime.version
      if (seen.has(key)) continue
      seen.add(key)
      log('verifying ' + input + ' on DSH ' + runtime.version + ' (' + runtime.kind + ')')
      const result = await verifyPlugin({
        input,
        runtime,
        configPath: first(options, 'config'),
        cwd: io.cwd,
        env: io.env,
        installed: options.installed === true,
        ignoreScripts: options['ignore-scripts'] === true,
        full: options.full === true,
        keepTemp: options['keep-temp'] === true,
        timeoutMs: timeoutSec * 1000,
        register: options.register === true,
        stateDir: first(options, 'state-dir'),
        keepHistory,
        tempParent: io.tempParent,
        allowVersion: options['allow-version'] === true,
        upgradeFrom: first(options, 'from'),
        companions: Array.isArray(options.with) ? options.with : [],
        expectTarballSha512: first(options, 'expect-tarball-sha512'),
        expectFilesSha256: first(options, 'expect-files-sha256'),
        expectGitHead: first(options, 'expect-git-head'),
        ...installEnvironmentOptions(options),
        log,
      })
      newReceipts.push(result.receipt)
      receipts.push(result.receipt)
      if (result.artifacts.keptTempDir !== null) log('temporary directory kept at ' + result.artifacts.keptTempDir)
    }
  }
  if (receipts.length === 0) throw new UsageError('matrix has no valid receipts to build; --merge paths must contain at least one valid receipt')
  const matrix = buildMatrix(receipts, { warnings: matrixWarnings })
  if (outDir !== undefined) {
    if (newReceipts.length > 0) writeCellReceipts(outDir, newReceipts)
    writeMatrixFiles(outDir, receipts, { warnings: matrixWarnings })
  }
  if (options.json === true) {
    io.stdout.write(JSON.stringify(matrix, null, 2) + '\n')
  } else if (options.quiet !== true) {
    io.stdout.write(matrixToMarkdown(matrix))
  }
  const verdict = matrixVerdict(receipts)
  return advisoryExitCode(verdictToExit(verdict), options, log, verdict, { setupFailure: receipts.some(packagingSetupFailure) })
}

async function runRuntimeCommand(parsed, io) {
  const { options } = parsed
  if ((options.dsh?.length ?? 0) > 1) throw new UsageError('runtime accepts at most one --dsh')
  const runtime = await resolveRuntime({ dsh: first(options, 'dsh'), cwd: io.cwd, env: io.env })
  const description = describeRuntime(runtime)
  if (options.json === true) io.stdout.write(JSON.stringify(description, null, 2) + '\n')
  else {
    io.stdout.write('DSH runtime: ' + description.version + ' (' + description.kind + ', ' + description.source + ')\n')
    io.stdout.write('command: ' + description.command + ' ' + description.argsPrefix.join(' ') + '\n')
  }
  return 0
}

export async function runCli(argv, io = {}) {
  const context = { cwd: io.cwd ?? process.cwd(), env: io.env ?? process.env, stdout: io.stdout ?? process.stdout, stderr: io.stderr ?? process.stderr, tempParent: io.tempParent }
  try {
    const parsed = parseArgs(argv)
    if (parsed.options.version === true || parsed.command === 'version') {
      context.stdout.write(packageVersion() + '\n')
      return 0
    }
    if (parsed.options.help === true || parsed.command === undefined || parsed.command === 'help') {
      context.stdout.write(helpText())
      return 0
    }
    switch (parsed.command) {
      case 'verify': return await runVerify(parsed, context)
      case 'matrix': return await runMatrix(parsed, context)
      case 'runtime': return await runRuntimeCommand(parsed, context)
      default: throw new UsageError('unknown command: ' + parsed.command)
    }
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : error instanceof UsageError ? 'usage-error' : 'internal-error'
    const message = sanitizeText(error instanceof Error ? error.message : String(error), 800)
    if (argv.includes('--json')) {
      try { context.stdout.write(JSON.stringify({ ok: false, error: { code, message } }) + '\n') } catch {}
    }
    try { context.stderr.write('dsh-plugin-runtime-gate: ' + code + ': ' + message + '\n') } catch {}
    return 2
  }
}

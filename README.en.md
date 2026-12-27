# dsh-plugin-runtime-gate

[简体中文](README.md) | [Project page](https://lizhijie429.github.io/dsh-plugin-runtime-gate/)

Runtime verification gate and compatibility matrix for DSH plugins. It installs your plugin into an **isolated temporary DSH profile**, boots the real headless agent loop with a loopback mock LLM, checks hook pass-through, activation, tool round-trips and workspace side effects, then emits **hash-bound receipts** and a **compatibility matrix**. A companion DSH Host plugin adds a graphical settings page for installed third-party plugins.

> **Unofficial**: community tool, not endorsed by DeepSeek, not a security audit and not a sandbox. Verification executes plugin code with your current user permissions inside a temporary `DSH_HOME`. L4 scenarios are author-declared; pure client UI behavior is not covered by the headless gate.

## What it does

- Packs a local plugin with real `npm pack` (or reads a `.tgz` / installed directory) and installs it with the real `dsh plugin --profile headless add` command, letting the official installer evaluate `engines.dsh` and select bundles.
- Runs a real `--profile headless` agent loop against a loopback-only Mock LLM speaking DeepSeek/Anthropic Messages SSE (no API key needed).
- Uses an internal probe plugin and harness to exercise built-in `write`/`edit` plus `gate_probe`, requiring 11 agent/tool/fs/cwd observations (`system-prompt/assemble`, `agent/pre-step`, `agent/request`, `llm/stream`, `tools/pre-execute|execute|post-execute|result`, `fs/write-intent`, `fs/edit-intent`, `working-directory/access`) and 11 stable lifecycle events (session/agent created/event/flush/disposed, inbox, assistant-stream, turn-stopping, status). Every waterfall has a `{ prepend: true }` entry sentinel and a tail sentinel with equal non-zero counts. The probe also reads Cordis `EventsService._hooks` at entry, tail, `tools/result` and lifecycle checkpoints: if any listener is appended after the tail (arbitrary timer delay or lazy registration from `session/created`), it records `chainViolations`, re-hangs the tail at the live end and fails `L3.hook-chain`; unavailable listener introspection also fails. The 500 ms registration wait is only an ordering optimization for common early registrations, not a correctness window. Removed/non-required listeners such as `agent/request-error` are no longer registered.
- Supports author-declared L4 scenarios in `dsh-plugin-runtime-gate.config.json`: scripted tool/text turns with assertions on offered tools, tool calls and inputs, tool results, system prompt fragments, workspace globs, exit code and final text. `.tgz` input automatically reads the packaged config (including a package-relative `profilePatch`); optional top-level `activationWorkspaceChanges` declares deliberate activation scaffolding and broad wildcard globs are warned about.
- Separates declared admission from observed behavior. Opt-in `--allow-version` grants DSH's exact-version exemption only inside the temporary profile (`--accept-risk`), then continues the real loop so a receipt can record `declared.admitted: false`, `exempted: true` and an observed `pass@L3`.
- `--from <old>` verifies upgrade behavior (previous artifact installed first, installed version replacement, bundle row not dropped); repeatable `--with <path>` installs companions into the same temporary profile, checks companion activation and audits bundle patch files for duplicate insert ids and cross-plugin overrides (`lib/composition.mjs`). Composition audit scope is exactly the target plus explicitly supplied companions; it does not read other plugins from a real profile.
- Records `subject.sourceGit {commit, dirty}` for directory inputs; `--expect-tarball-sha512`, `--expect-files-sha256` and `--expect-git-head` fail at L0 before any install when the artifact identity differs from the reviewed one. The `L0.expectations` evidence records `expected`, `actual`, `mismatches` and `matched` so a passing receipt binds the reviewed identity it was checked against.
- `--full` adds L5: `dsh plugin remove` must leave the profile bootable and the target loader entry absent.
- Writes `receipt.json` / `summary.md` per run and `matrix.json` / `matrix.md` across runtimes; optionally updates `$DSH_HOME/runtime-gate/registry.json`.
- The bundle **Settings** tab and, when enabled, the DSH settings section **Runtime Gate** (`运行时门禁`) show installed third-party plugins, status/staleness, latest evidence and explicit re-verify / copy-command actions.
- Root `action.yml` is a reusable composite GitHub Action that installs DSH/pnpm, runs verification, uploads evidence and exposes verdict/level/receipt plus `files-sha256` / `tarball-sha512` / `receipt-digest` outputs; this repository's Ubuntu CI runs the real-DSH integration suite against `0.3.0-rc.4`, `0.3.0-rc.5` and `0.4.0-rc.1`, and the publish gate runs it against `0.4.0-rc.1`.
- Advisory-first operation: CLI `--advisory` and Action `advisory: 'true'` keep the real `verdict` in the receipt but exit 0 for a produced verification `fail`/`inconclusive` result; packaging, usage and runtime setup errors still exit 2. Action example: [`examples/advisory-review.yml`](examples/advisory-review.yml).

## Receipt consumer contract

Receipts are self-contained evidence for CI, review queues and listing tools, with two distinct identity digests:

- `tarballSha512` (SRI) identifies the exact tarball bytes verified. A Host/`--installed` direct repack produces different tarball bytes and must not be compared with npm `dist.integrity`.
- `filesSha256` is a deterministic digest over sorted relative paths, lengths and per-file SHA-256; it stays stable across `npm pack`, provided tarball and installed-dir modes. Use it to compare reviewed content with installed content.
- `receiptDigest` is an integrity checksum, not a signature; it changes on every run because it covers timestamps and observations.
- The receipt carries no npm provenance, repository URL, workflow or review decision; those stay with the publishing/listing layer.

The full field table, review-time/listing-time/install-time consumption flows and additive v1 versioning policy live in [`docs/RECEIPT-CONSUMER-CONTRACT.md`](https://github.com/lizhijie429/dsh-plugin-runtime-gate/blob/main/docs/RECEIPT-CONSUMER-CONTRACT.md).

## What it does not do

- No security audit, sandbox, real-model evaluation or UI rendering.
- Pure client plugins become `inconclusive / client-only-not-covered`, not pass.
- It never installs, enables, removes or edits plugins in your user profile; explicit verification runs only in a temporary `DSH_HOME`.
- It never bypasses compatibility checks in your real profile. `--allow-version` is an explicit opt-in that grants DSH's exact-version exemption only inside the disposable temporary profile and is recorded in the receipt.

## Requirements

- DSH `^0.3.0-rc.4 || ^0.4.0-rc.1` (verified with real DSH `0.3.0-rc.4`, `0.3.0-rc.5` and `0.4.0-rc.1`). Versions outside that range, such as `0.2.2-rc.5` and `0.4.0-alpha.*`, are filtered out.
- CLI runtime Node.js `^24.22.3 || >=26.13.1` (the same requirement DSH 0.4 enforces). The bundled DeepSeek Harness Desktop runtime satisfies it.
- Local directory packing needs `npm`. DSH Desktop CLI provides its own pnpm; npm-installed DSH needs `pnpm` on `PATH` for `plugin add`.

## Install

```bash
# As a DSH bundle with settings page (recommended)
dsh plugin --profile web add dsh-plugin-runtime-gate
# Equivalent short form: dsh plugin add dsh-plugin-runtime-gate

# CLI only
npx dsh-plugin-runtime-gate --help
```

Host defaults (`cordis.patch.yml`): `enabled: true`, `showInSettings: false`, `maxAgeDays: 7`, `autoVerify: 'off'`, `runtimePath: ''`, `keepHistory: 50`. `autoVerify: 'on-stale'` only re-verifies plugins that already have a receipt and became stale after a DSH/plugin version change.

## Quick start

```bash
# L0-L3 (L4 automatically from the plugin root or from inside a .tgz artifact)
npx dsh-plugin-runtime-gate verify ./my-plugin --out runtime-gate-out
npx dsh-plugin-runtime-gate verify ./my-plugin-1.0.0.tgz --full --json --out runtime-gate-out

# With L5 uninstall, JSON receipt and local registry
npx dsh-plugin-runtime-gate verify ./my-plugin --full --json --register --out runtime-gate-out

# Declared too narrow but actually runnable: temporary exact-version exemption only
npx dsh-plugin-runtime-gate verify ./my-plugin.tgz --allow-version --full --json

# Upgrade and companion composition checks (--with is repeatable)
npx dsh-plugin-runtime-gate verify ./my-plugin-1.1.0.tgz --from ./my-plugin-1.0.0.tgz --with ./companion.tgz --full

# Release gate: refuse artifacts whose bytes differ from the reviewed hashes
npx dsh-plugin-runtime-gate verify ./my-plugin.tgz --expect-tarball-sha512 sha512-... --expect-files-sha256 sha256:...

# Advisory run: still emit the real fail/inconclusive verification receipt, but exit 0; packaging/setup errors still exit 2
npx dsh-plugin-runtime-gate verify ./my-plugin.tgz --expect-tarball-sha512 sha512-... --advisory --json --out runtime-gate-out

# Explicit desktop runtime (Windows example)
npx dsh-plugin-runtime-gate verify ./my-plugin --dsh "D:\Program Files\DeepSeek Harness\DeepSeek Harness.exe" --full

# Inspect auto-detected runtime
npx dsh-plugin-runtime-gate runtime --json

# Verify across multiple runtimes or merge existing receipts
npx dsh-plugin-runtime-gate matrix ./my-plugin --dsh <runtime-A> --dsh <runtime-B> --full --out matrix-out
npx dsh-plugin-runtime-gate matrix --merge runtime-gate-out --merge other-out --out matrix-out
```

## CLI reference

Commands: `verify [plugin]`, `matrix [plugin]`, `runtime`, `help`.

| Option | Meaning |
|---|---|
| `--dsh <spec>` | DSH package dir, `lib/bin.js`, `package.json`, desktop executable or exact version; repeatable for `matrix` |
| `--config <file>` | L4 scenario config (default: plugin config on disk or inside the input tarball; explicit flag wins) |
| `--out <dir>` | Write receipt/summary or matrix artifacts (and per-cell receipts for new matrix runs) |
| `--json` | Machine-readable JSON on stdout; progress stays on stderr |
| `--full` | Include L5 clean-uninstall check |
| `--allow-version` | Grant DSH exact-version exemption only inside the temporary profile, then observe the real run |
| `--from <path>` | Install this previous artifact first to verify the upgrade path |
| `--with <path>` | Install a companion plugin alongside the target (repeatable); checks activation and patch composition |
| `--expect-tarball-sha512 <sri>` | Fail at L0 unless the packed tarball matches the expected SHA-512 SRI |
| `--expect-files-sha256 <digest>` | Fail at L0 unless the packed file digest matches |
| `--expect-git-head <commit>` | Fail at L0 unless a directory input is at the expected Git commit and has a clean worktree (`sourceGit.dirty === false`) |
| `--advisory` | Exit 0 for a produced verification `fail`/`inconclusive` receipt or matrix while keeping the real verdict; packaging/setup/usage errors still exit 2 |
| `--installed` | Pack an already-installed directory directly without lifecycle scripts (used by Host settings page) |
| `--ignore-scripts` | Pass `--ignore-scripts` to `npm pack` |
| `--keep-temp` | Keep the temporary DSH home/workspaces and print their path |
| `--timeout <seconds>` | Per-command / per-run timeout (default 180) |
| `--install-timeout <seconds>` | Timeout for `dsh plugin add`/`remove` operations (default: `--timeout`) |
| `--host-services <none\|web>` | Opt in to real official DSH host providers (`webServer`, `connection`, `workspaceFiles`) in the temporary headless profile |
| `--strict-dep-builds <true\|false>` | Set pnpm `strictDepBuilds` in the temporary profile |
| `--allow-build <pkg>` | Let pnpm run this package's build script in the temporary profile (repeatable) |
| `--ignore-build <pkg>` | Explicitly ignore this package's build script in the temporary profile (repeatable) |
| `--pnpm-store <dir>` | Reuse an explicit pnpm store directory for dependency installation |
| `--prefer-offline` | Prefer cached pnpm metadata/content before using the registry |
| `--offline` | Make pnpm installs offline-only and fail fast on cache misses |
| `--register` | Upsert the receipt into `$DSH_HOME/runtime-gate/registry.json` |
| `--state-dir <dir>` | Override registry state directory |
| `--keep-history <n>` | Maximum registry receipts (default 50) |
| `--merge <path>` | (`matrix`) Merge receipts from existing files/directories (must yield at least one valid receipt); repeatable |
| `--quiet` | Suppress human-readable summary |

Strict-mode exit codes: `0` pass, `1` fail (packaging failures emit a fail receipt and exit 1), `2` usage/runtime error, `3` inconclusive. With `--advisory`, only normal verification `fail`/`inconclusive` results exit 0; packaging failures and invalid `matrix --merge` inputs remain setup errors and exit 2.

## Runtime resolution

Explicit `--dsh` wins, then `DSH_RUNTIME_PATH` / `DSH_INSTALL_DIR`, otherwise auto-detect from: project/plugin ancestors (`node_modules/@deepseek-ai/dsh`), common DeepSeek Harness Desktop locations, and `PATH` shims (`dsh` / `dsh.cmd`, recognizing both desktop wrappers and npm `lib/bin.js` installs). Each candidate is probed with `--version`; unsupported versions are filtered out and the highest supported semver is selected. Desktop runtimes are invoked as `DeepSeek Harness.exe --expose-internals <dsh-desktop-host/lib/cli.js>` with `ELECTRON_RUN_AS_NODE=1`, without a shell.

## Verification levels

| Level | Meaning |
|---|---|
| L0 | Packed manifest, declared range, artifact hashes and Git metadata read; optional `--expect-*` identity assertions pass and record `expected` / `actual` / `matched` in `L0.expectations` evidence |
| L1 | Real `dsh plugin add` succeeded (including after an opt-in temp exemption); bundle selected; installed version matches; optional `--from` upgrade baseline and `--with` companions installed; composition audit has no duplicate/cross-plugin conflicts |
| L2 | Probe observed the target (and any `--with` companion) loader entries active (`state === 2`, not disabled) |
| L3 | Real headless loop completed; 11 agent/tool/fs/cwd hooks/observations and 11 lifecycle events passed through; built-in `write`/`edit` and `gate_probe` round-trips succeeded; only expected workspace changes; no runtime errors |
| L4 | Every author-declared scenario and assertion passed (packaged tarball config auto-loaded) |
| L5 | After `dsh plugin remove`, profile manifest no longer references the target; headless profile still boots and target entry is absent |

Verdict: any `fail` → `fail`; else any `inconclusive` → `inconclusive`; else `pass`. `highestLevel` only advances sequentially: a failed L2 does not claim L3 loop success, and failed L3 does not claim L4/L5.

Activation classification: no entry + client-only manifest → `inconclusive/client-only-not-covered`; waiting for missing services → `inconclusive/env-service-missing`; disabled/failed state → `fail/entry-inactive`; no entry → `fail/entry-missing`. Missing services are computed from a live, stable Loader snapshot (not shutdown teardown); `--host-services web` composes the real official `webServer`, `connection` and `workspaceFiles` providers plus the temporary profile's credential source so desktop/web-style host plugins can activate without fake stubs.

A build-script rejection under the isolated default pnpm policy is reported as `inconclusive/build-script-blocked` with structured `evidence.diagnostics` (for example `ERR_PNPM_IGNORED_BUILDS`). Pass `--strict-dep-builds`, `--allow-build` or `--ignore-build` to reproduce a specific profile policy; an explicit policy that still blocks installation remains a failure.

## L4 scenario configuration

Place `dsh-plugin-runtime-gate.config.json` at the plugin root (or pass `--config`). When the input is a `.tgz`, `package/dsh-plugin-runtime-gate.config.json` is read automatically; `profilePatch` must be a package-relative path inside the tarball. Schema: `schema/scenario.v1.schema.json`; example: `examples/dsh-plugin-runtime-gate.config.json`.

```json
{
  "schemaVersion": 1,
  "timeoutSec": 120,
  "scenarios": [{
    "name": "hello tool greeting",
    "prompt": "Call the hello tool for Ada, then reply Done.",
    "llm": [
      { "tool": "hello", "input": { "name": "Ada" } },
      { "text": "Done." }
    ],
    "expect": {
      "toolsAvailable": ["hello", "gate_probe"],
      "toolCalls": [{ "name": "hello", "status": "ok", "input": { "name": "Ada" } }],
      "toolResultContains": "Hello, Ada",
      "systemPromptContains": ["..."],
      "workspaceChanges": ["out/*.txt"],
      "exitCode": 0,
      "finalTextContains": "Done."
    }
  }]
}
```

- Up to 20 uniquely named scenarios; each `llm` script has 1–50 steps, each step exactly one of `{ tool, input? }` or `{ text }`.
- Optional `profilePatch` resolves relative to the config file and must exist; it is passed as an extra `--patch` for scenario runs.
- Optional top-level `activationWorkspaceChanges` is a string-array of workspace-relative globs for files the target plugin deliberately creates or changes during the generic activation/probe run. The probe marker is still mandatory and any undeclared change still fails `L3.workspace`. This relaxes the activation-phase check: use narrow paths, broad wildcard-only patterns emit warnings, and the receipt's `L3.workspace.evidence.expectedAllowed` lists the effective allowances.
- Main-agent requests (with `tools`) consume script steps. Auxiliary no-tools requests (e.g. session title) always get plain text and do not consume steps.
- `expect` keys: `toolsAvailable`, `toolCalls` (input subset match + result status), `toolResultContains`, `systemPromptContains`, `workspaceChanges` (all observed changes must match a listed `*`/`?` glob), `exitCode`, `finalTextContains`.
- A text-only scenario requires the 4 model hooks it can reach (`system-prompt/assemble`, `agent/pre-step`, `agent/request`, `llm/stream`). Tool scenarios add the 4 tools hooks; scenarios scripted to call built-in `write`/`edit` add `fs/write-intent` and `fs/edit-intent`. Generic L3 always requires all 11 hooks/observations plus the 11 stable lifecycle events.

## Receipts, registry and matrix

A receipt (`schema/receipt.v1.schema.json`, kind `dsh-plugin-runtime-gate/receipt`) contains runner, optional `environment` (`pnpm.policySource/strictDepBuilds/allowBuilds`, install timeout/offline/store mode, `hostServices`), subject (`enginesDsh`, `tarballSha512`, `filesSha256`, `fileCount`, kinds, optional `sourceGit` and `upgradeFrom`), runtime tuple, declared range/admission/exemption (`exempted`, `exemption: 'temp-exact-version'`), verdict, highest level, checks, compact observations (including optional `companions` and `composition`), warnings and `receiptDigest`. `receiptDigest` is an integrity digest, not a signature; npm provenance is verified on the registry side. `filesSha256` is deterministic over sorted relative paths/content hashes; `tarballSha512` is SRI over the exact installed tarball bytes; `receiptDigest` is SHA-256 over canonicalized receipt content excluding itself. When expectations are supplied, `L0.expectations.evidence` records `expected`, `actual`, `mismatches` and `matched`. Diagnostics redact Windows, UNC and common POSIX absolute paths, and checks/evidence/observations/warnings are recursively sanitized before the digest is computed; receipts contain no absolute paths, environment values or full system prompts. See [`docs/RECEIPT-CONSUMER-CONTRACT.md`](https://github.com/lizhijie429/dsh-plugin-runtime-gate/blob/main/docs/RECEIPT-CONSUMER-CONTRACT.md) for stable consumer semantics.

Local registry: `$DSH_HOME/runtime-gate/registry.json` (`schemaVersion: 1`, `receipts` deduped by plugin artifact + runtime tuple + runner version, newest `keepHistory`). Corrupt files are ignored with warnings.

UI/status classification: `verified-scenarios`, `verified-loop`, `boot-only`, `stale` (DSH/plugin version, platform or arch mismatch), `aged` (older than `maxAgeDays`), `failed`, `inconclusive`, `unverified`.

`matrix.json` (`schema/matrix.v1.schema.json`) groups receipts by plugin name+version+filesSha256 into subjects; each `(dshVersion, platform, arch, runnerVersion)` tuple keeps its newest receipt as one cell. `declaredAdmitted` (installer accepted) and `verdict`/`highestLevel` (observed evidence) stay separate.

## Settings entry

- **Bundle settings (always available)**: open **Plugins** → the installed bundle → **Settings** tab. The bundle always registers `plugins.bundle.config` keyed by package name `dsh-plugin-runtime-gate`.
- **DSH Settings dialog entry** (`showInSettings`, default `false`): tick **Show entry in DSH Settings dialog** on the bundle settings page and save to add **Runtime Gate** to the Settings dialog navigation; clear it and save to remove the entry. The change applies immediately.

## DSH Host settings page

The bundle inserts row `runtime-gate` (`dsh-plugin-runtime-gate`). The settings page is always available from the bundle detail's **Settings** tab; the DSH Settings dialog entry is opt-in:

- **Plugins → this bundle → Settings**: `plugins.bundle.config` (key `dsh-plugin-runtime-gate`, locale namespace `settings.runtime-gate`).
- **Settings → Runtime Gate**: `settings.section` (id `runtime-gate`, order 90) and its monochrome 16px outline `settings.section.icon` (same id, `currentColor`), registered only while `showInSettings` is `true` (default `false`). The browser client follows the served namespace through `ctx.configForms.whileServed(['runtime-gate'], ...)`.

`dsh.client.inject` declares locale, ui-primitives, ui-settings and ui-plugin-manager; the client `inject` is `['slots', 'locale', 'configForms']`. Select controls use the shared DSH `Menu` + `IconChevronDownOutlineRegular` primitives, and all colours/radii come from `--dsw-alias-*` / `--dsw-radius-*` tokens.

- Overview counts, current DSH version, registry receipt count and refresh.
- Settings form for `enabled`, `showInSettings`, `maxAgeDays`, `autoVerify`, `runtimePath`, `keepHistory`. It reads the `configForms` snapshot (`loading` / `ready` / `error`, `value`, `writable`, `revision`) and subscribes to changes; Save submits atomic `{op:'set', path:[key], value}` operations for changed fields through `form.mutate(ops, revision)`; Restore defaults submits `{op:'unset', path:[key]}` for all six fields; Discard re-adopts the latest snapshot. Revision conflicts keep the dirty draft and ask for confirmation; read-only, loading and unavailable (with retry) states are separate.
- Installed third-party plugin table with status badge, staleness reasons, latest evidence summary and receipt count.
- Re-verify runs the same CLI against the discovered installed package dir in a temporary DSH_HOME; one job at a time, status polling, cancel request (including before the child process handle arrives). Package names are validated and must already be in the discovered list.
- Copy command action for running the equivalent CLI verification manually.
- Optional read-only `runtime_gate` tool (`status`/`list`) when the tools service is available; unknown actions return `ok: false`.
- Fixed viewport-clamped hint bubbles, bottom-right overlay toast, token-only cards, and footer action order Save → Discard → Restore defaults.

### Status/job API

`/runtime-gate/api` is registered only when `webServer.host` is loopback, with `auth: 'required'`, custom `X-Runtime-Gate: 1` header, same-origin check for `Origin`, and `Cache-Control: no-store`.

- `GET`: status board (`plugins`, `summary`, `config`, `defaults`, `fields`, `runtime`, `running`, `lastRun`).
- `POST { action: 'verify', name }`: start one explicit verification job (409 when busy, 404 when not installed).
- `POST { action: 'cancel' }`: request cancellation of the running job.
- Configuration writes intentionally do **not** use this API: the browser writes only through `ctx.configForms`, and the Host has no `configEditor` and rejects the removed `save-config` / `reset-config` actions with 400.

`autoVerify: 'on-stale'` schedules a check after mount, after `plugin-manager/changed`, and after `loader/volatile-update` (settings saved); it only picks installed plugins with an existing receipt whose status is `stale`, at most one job at a time, and attempts each stale tuple at most once per Host lifecycle. It never runs unknown or never-verified plugins.

## Security and privacy

- Plugin-under-test runs with a positive-allowlist environment: system essentials, PATH, locale and proxy variables survive; anything token/secret/password/key/auth/cookie/session-like and CI-injected variables (`ACTIONS_*`, `GITHUB_*`, `RUNNER_*`, etc.) are dropped, then only temporary `DSH_HOME`, loopback mock URL and a fake key are added. On Windows the system roots (`SystemRoot`, `windir`, `SystemDrive`, `ProgramData`, `ComSpec`) are normalized to expanded absolute paths (for example `%SystemDrive%\ProgramData` becomes `C:\ProgramData`), and unresolvable cache/temp variables are dropped so PowerShell/CLR cannot materialize a literal `%SystemDrive%\ProgramData\Microsoft\Windows\Caches` directory in the current workspace.
- User profiles are not read or written. Verification uses a fresh temp home, temp workspaces and cleans up by default (`--keep-temp` keeps it for inspection).
- Child processes have timeouts and tree termination (Windows `taskkill /T /F`, POSIX process groups).
- Mock LLM binds `127.0.0.1` ephemeral port only; `NO_PROXY` includes loopback to avoid proxy interception.
- Receipts/logs omit absolute paths, environment values and full prompts; common token shapes are redacted and diagnostics truncated.
- **Not a sandbox**: plugin code still runs with the current user's privileges and can access files/network/environment. Treat verification as evidence, not a security clearance.

## Failure codes

`pack-failed`, `install-failed`, `install-timeout`, `declared-incompatible`, `compatibility-exemption-failed`, `build-script-blocked`, `bundle-not-selected`, `upgrade-bundle-dropped`, `installed-version-mismatch`, `unsupported-platform`, `probe-install-failed`, `probe-observations-missing`, `entry-missing`, `entry-inactive`, `client-only-not-covered`, `env-service-missing`, `loop-timeout`, `loop-failed`, `probe-tool-not-called`, `probe-tool-error`, `probe-tool-assertion-failed`, `unexpected-model-request`, `fs-tool-missing`, `fs-tool-error`, `fs-hook-chain-broken`, `hook-chain-broken`, `lifecycle-event-missing`, `unexpected-workspace-change`, `probe-marker-missing`, `unhandled-rejection`, `scenario-config-invalid`, `scenario-assertion-failed`, `scenario-tool-missing`, `companion-pack-failed`, `companion-name-conflict`, `companion-install-failed`, `companion-declared-incompatible`, `companion-bundle-not-selected`, `companion-entry-inactive`, `duplicate-insert-id`, `cross-plugin-config-override`, `upgrade-from-pack-failed`, `upgrade-name-mismatch`, `upgrade-from-failed`, `upgrade-from-bundle-not-selected`, `artifact-expectation-mismatch`, `git-head-mismatch`, `uninstall-failed`, `cleanup-failed`, `runtime-unavailable`, `runtime-probe-failed`, `runtime-unsupported`, `usage-error`, `internal-error`.

## Limitations

- Mock LLM does not test real model quality, prompts, real network tools or multimodal behavior.
- Headless mode does not render or exercise the web client UI, slash commands, child sessions or interactive approval panels; pure client plugins remain `inconclusive/client-only-not-covered`. Headless runs use `--approval-policy never`; the probe registers only the required hooks and no longer collects optional `approval/request` / `user-questions/request` events.
- Probe depends on empirically observed DSH 0.3.0-rc.4/rc.5 and 0.4.0-rc.1 hook signatures, Cordis `EventsService._hooks` listener-array order, and loader state semantics (`state === 2` active); it must be updated if DSH changes them. Every waterfall gets a `{ prepend: true }` entry sentinel plus a tail sentinel; both counts must match, and deterministic registry checks fail if any listener is appended after the tail or if introspection is unavailable. The 500 ms wait is only an ordering optimization, not a guarantee. DSH `^0.3.0-rc.4 || ^0.4.0-rc.1` is the declared and tested baseline; `0.2.x` is explicitly rejected. `matrix` only covers installed supported runtimes.
- L4 scenarios cover only what the author declares; tool-call inputs are subset-matched and workspace globs are permissive by declaration. `activationWorkspaceChanges` relaxes the generic activation check; broad wildcard-only globs produce warnings.
- `--with` composition auditing covers only the target plus explicitly supplied companion artifacts; it does not read other plugins already installed in a real profile. Add every related plugin via `--with` for a joint audit. It reads the DSH 0.3/0.4 flat patch format (top-level `- id:` overrides and `- insert:` row lists, including nested `group: true` rows) while still accepting legacy block-form `update`/`remove`. It fails duplicate insert ids and cross-plugin overrides inside the verified group, records external/core overrides as warnings, and does not replace a full profile-wide conflict scanner.
- Receipts are hash-bound integrity evidence, not signed attestations or an audit ledger; npm provenance and commit/review identity must be checked externally (use `--expect-*` in CI).
- The isolated temporary profile does not inherit a real profile's pnpm build policy, store configuration or `prefer-offline` setting. Build scripts are never auto-authorized; reproduce a target policy explicitly with `--strict-dep-builds`, `--allow-build` and `--ignore-build`, and reuse caches explicitly with `--pnpm-store` / `--prefer-offline` / `--offline`. Plugin add/remove is retried once on transient `EPERM/EBUSY/EAGAIN/ETXTBSY`.
- `--host-services web` widens coverage with real official DSH providers only; it is not a full desktop profile and does not use fake service stubs. Other desktop-only services may still end in `inconclusive/env-service-missing`.
- Install failure receipts retain only a bounded, path/token-redacted error code and excerpt; use `--keep-temp` to inspect full DSH/pnpm logs. `ERR_PNPM_FETCH_404` and other deterministic install errors remain failures, while timeouts, recognized network codes and explicit offline cache misses (`ERR_PNPM_NO_OFFLINE_*`) are reported as inconclusive environment failures.

## Development

```bash
cd dsh-plugin-runtime-gate
npm test            # unit + real-DSH integration; skips only when no DSH exists and RUNTIME_GATE_REQUIRE_DSH!=1; unsupported/unusable candidates fail
npm run pack:check  # real npm pack and tarball/content checks
npm run verify      # both
```

Integration tests use fixtures under `test/fixtures/` (`hello`, `--installed` direct-pack mode, `bad-hook`, `bad-hook-plain`, `bad-hook-late`, `bad-hook-late-800`, `bad-hook-lazy`, `bad-companion`, `bad-fs-hook`, `bad-file`, `crash`, `incompatible`, `companion`) with an isolated sandbox and a per-test temp parent; they cover tarball L4 discovery, L0 hash/Git expectations, `--allow-version`, `--from`, `--with`, bundle/plain/200 ms/800 ms/lazy/companion tail-coverage violations and schema/matrix diagnostics, assert the fake user `DSH_HOME` is unchanged and each verification temp dir is removed. See `docs/DETAIL.md` for architecture.

### Reusable GitHub Action

Root `action.yml` is a composite action. It installs DSH (default `0.4.0-rc.1`, Node `24.22.3`) and pnpm 11, runs the bundled CLI with `--json --out`, uploads the evidence directory and exposes `verdict`, `highest-level`, `receipt-path`, `exit-code`, `files-sha256`, `tarball-sha512` and `receipt-digest`. `advisory: 'true'` keeps the real verdict but does not fail the job for a produced verification fail/inconclusive receipt; packaging/runtime setup errors still fail. See `examples/advisory-review.yml`. After the release tag exists:

```yaml
- uses: actions/checkout@v4
- uses: lizhijie429/dsh-plugin-runtime-gate@v0.4.0
  with:
    plugin-path: .
    full: 'true'
    out: runtime-gate-out
```

Other inputs: `dsh-version`, `node-version`, `config`, `allow-version`, `host-services`, `strict-dep-builds`, `allow-build` / `ignore-build` (one package name per line), `pnpm-store`, `prefer-offline`, `offline`, `install-timeout`, `advisory`, `upgrade-from`, `companions` (one path per line), `expect-tarball-sha512`, `expect-files-sha256`, `expect-git-head`, `register`, `dsh-path`, `skip-dsh-install`. Use `dsh-path`/`skip-dsh-install` when the caller pre-installs a runtime; pass `companions` for `--with` runs.

## Release and CI (maintainers)

This repository publishes with GitHub Actions and npm Trusted Publishing (OIDC); no npm token is stored in the repository or in Secrets.

### npm Trusted Publisher

On npmjs.com open the package → **Settings → Trusted Publisher → GitHub Actions**:

| Field | Value |
|---|---|
| Repository | `lizhijie429/dsh-plugin-runtime-gate` |
| Workflow filename | `publish.yml` |
| Permissions | at least `npm publish` (npm may also list `npm stage publish` and `npm dist-tag`; the workflow only runs `npm publish`) |

`.github/workflows/publish.yml` matches that configuration: it requests the OIDC token with `permissions: id-token: write`, installs DSH `0.4.0-rc.1` + pnpm 11, sets `RUNTIME_GATE_REQUIRE_DSH=1`, and runs `npm run verify` on Node 24.22.3 + npm 11 (unit tests, real-DSH integration tests and `pack:check`). It asserts that tests ran and passed, that zero tests were skipped, and that the real `integration: real DSH verifies a plugin` case appears in the output. It also checks that a `v*` tag equals `package.json` version, and publishes with `npm publish --provenance --access public`. A version already present on npm is skipped instead of re-published.

A newly added Trusted Publisher starts as **Pending validation** on npm. Publish successfully once before the deadline shown on npmjs.com to validate it; otherwise the configuration expires and must be added again. As a token fallback, store a granular token in the `NPM_TOKEN` repository secret and add `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}` to the `Publish to npm` step. Never commit `.npmrc` or a token.

### Release steps

```powershell
cd dsh-plugin-runtime-gate
# 1. Sync version, CHANGELOG and docs; start from a clean working tree
npm run verify                                     # with a local DSH this also covers L1-L5 integration tests + pack:check
git add .
git commit -m "release: v0.4.0"
git tag v0.4.0                                      # must equal package.json version (without the leading v)
git push origin main --tags                         # triggers publish.yml
```

- Pushing a `v*` tag triggers `.github/workflows/publish.yml`; the workflow can also be started manually with `workflow_dispatch` (manual runs publish the current `package.json` version without a tag check).
- Run `npm run verify` on a machine with DSH `^0.3.0-rc.4 || ^0.4.0-rc.1` before tagging as well: the Ubuntu publish gate installs DSH 0.4 and runs the real integration tests, while Windows local runs remain the cross-platform verification.
- `prepublishOnly` is `npm run verify`, so a local `npm publish` (npm login/OTP required) runs the same tests and packed-file checks first.

### CI

`.github/workflows/test.yml` runs `npm test` and `npm run pack:check` on Node.js `24.22.3` on `ubuntu-latest` and `windows-latest` for pushes, pull requests and manual runs. On Ubuntu it installs each supported DSH version from the matrix (`0.3.0-rc.4`, `0.3.0-rc.5` and `0.4.0-rc.1`) plus `pnpm@11` so the real-DSH integration tests actually run for every baseline; the Ubuntu step sets `RUNTIME_GATE_REQUIRE_DSH=1` and asserts `skipped 0` and the presence of `integration: real DSH verifies a plugin` in the test output. The Windows job runs unit tests and `pack:check` (integration skips without a DSH runtime there, but a found-but-unsupported or unprobeable runtime fails). The package has zero runtime npm dependencies and vendors its required copies under `vendor/`. `pack:check` verifies the publish whitelist, required files and BOM-free text, and rejects `.github/`, `test/`, `scripts/`, `docs/`, `tmp/` and other non-release content from the tarball.

## Plugin market and community listings

- Unified plugin-market index (format 1): <https://lizhijie429.github.io/dsh-plugins/index.json>. In DSH open **Plugins → Experimental plugins → enable Custom plugin market → Discover → Add index source** and paste the URL to subscribe to all four plugins by lizhijie429.
- Single-plugin index (format 1): <https://lizhijie429.github.io/dsh-plugin-runtime-gate/index.json>. `npm run market:index` rebuilds it from published npm versions; it refuses to advertise an unpublished `package.json` version unless `MARKET_INDEX_ALLOW_UNPUBLISHED=1` is set for debugging.
- Versions and install artifacts follow the published npm package `dsh-plugin-runtime-gate`.
- This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.

## License

MIT. Vendored files under `vendor/` retain their upstream MIT notices.

## Other plugins

- [DSH Task Notifier](https://github.com/lizhijie429/dsh-task-notifier)
- [Temp file](https://github.com/lizhijie429/dsh-root-temp-guard)
- [Push Privacy Guard](https://github.com/lizhijie429/dsh-push-privacy-guard)

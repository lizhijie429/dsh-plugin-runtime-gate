# Changelog

## 0.1.2

- **Documentation and landing page**: simplified `README.md` around purpose, problems solved, core capabilities and usage; added a bilingual GitHub Pages landing page with the verification pipeline, L0–L5 levels, CLI examples, L4 scenario sample, settings and a DSH plugin family section; both READMEs link to the project page.

## 0.1.1

- **Trusted publishing & CI**: add `.github/workflows/publish.yml` for npm Trusted Publishing over GitHub Actions OIDC (npm 11, Node 24, `npm run verify`, tag/version check, skip already-published versions, `npm publish --provenance --access public`) and `.github/workflows/test.yml` for `npm test` + `pack:check` on Ubuntu/Windows Node 24; document the Trusted Publisher setup and release steps in `README.md` / `README.en.md` and `docs/DETAIL.md`.
- **Packaging & tests**: `pack:check` rejects `.github/` in the npm tarball; manifest tests assert the workflow release contract; the `prependPath` unit test is platform-aware so Ubuntu CI passes.
- **Runtime locator fix**: desktop runtime candidates now require the executable file to exist, so POSIX desktop shims select the actual `DeepSeek Harness` binary instead of a nonexistent lowercase candidate.

## 0.1.0

Initial release.

- **CLI** (`dsh-plugin-runtime-gate`): `verify`, `matrix`, `runtime`, `help`; exit codes 0 pass / 1 fail / 2 setup or usage / 3 inconclusive.
- **Runtime locator**: auto-detects npm `@deepseek-ai/dsh` packages, DeepSeek Harness Desktop executables and `dsh`/`dsh.cmd` shims; filters to `^0.3.0-rc.4`; supports Electron-as-Node invocation and `app.asar` anchors.
- **Isolated verification pipeline**: `npm pack` or tarball/installed-directory pack, temporary `DSH_HOME`, real `dsh plugin --profile headless add`, internal `dsh-runtime-gate-probe` dependency plus overlay, loopback Mock LLM Messages SSE server, real headless agent loop, workspace/loader/hook observations and cleanup.
- **Levels**: L0 manifest, L1 install/bundle/probe, L2 activation, L3 gate loop (7 hooks, `gate_probe` round-trip, workspace guard), L4 author-declared scenarios (`dsh-plugin-runtime-gate.config.json`), L5 `--full` clean uninstall.
- **Receipts & matrix**: deterministic `filesSha256`, SRI `tarballSha512`, canonical `receiptDigest`, `receipt.json`/`summary.md`, `matrix.json`/`matrix.md`, `matrix --merge`, JSON Schemas under `schema/`.
- **Local registry**: `$DSH_HOME/runtime-gate/registry.json`, tuple matching, `stale`/`aged`/status classification, `--register` / `--state-dir` / `--keep-history`.
- **DSH Host plugin**: bundle row `runtime-gate`; protected loopback status/job API (`/runtime-gate/api`, `auth: 'required'`, `X-Runtime-Gate`, same-origin) with GET board plus explicit `verify`/`cancel` job control (409 concurrency, pre-spawn safe cancel), `autoVerify: 'on-stale'` opt-in (re-armed by `loader/volatile-update`, one attempt per stale tuple), optional read-only `runtime_gate` tool. Configuration is written only through DSH `ctx.configForms`, not a side HTTP endpoint.
- **Settings page**: localized `zh`/`en` `settings.section` (id `runtime-gate`, order 90), `settings.section.icon` (16px monochrome outline) and `plugins.row.config` (key `dsh-plugin-runtime-gate#runtime-gate`), registered inside `configForms.whileServed` and injected through `['slots', 'locale', 'configForms']`. Uses shared `Menu`/`IconChevronDownOutlineRegular`, revision-bound `mutate` set/unset ops with draft-preserving conflicts, token-only DSH cards/rows, fixed viewport-clamped hints and bottom-right overlay toast. Status board, evidence summaries, staleness reasons, re-verify/cancel and copy-command are preserved.
- **Icons**: `assets/icon.svg` redrawn as a 36×36 transparent-background family icon (light-blue→deep-blue gradient play circle, white glyph, teal check badge); the settings rail glyph is a matching 16px outline play circle.
- **Integrity hardening**: receipts are digest-validated on registry reads, `matrix --merge` scans, matrix aggregation and `upsertReceipt` (tampered/invalid records ignored with warnings, refused on write); explicit unsupported runtime versions report `runtime-unsupported`; CLI progress logs honour the injected stderr stream; Windows child environments normalize `SystemRoot`/`windir`/`SystemDrive`/`ProgramData`/`ComSpec` to expanded absolute paths so stripped or raw `REG_EXPAND_SZ` environments cannot make PowerShell/CLR create a literal `%SystemDrive%` cache directory in the workspace.
- **Security/privacy**: positive-allowlist child environment, temporary DSH homes/workspaces, no user profile writes, receipt redaction, loopback-only Mock LLM.
- **Tests**: unit suites plus real-DSH integration fixtures (`hello`, `--installed`, `bad-hook`, `bad-file`, `crash`, `incompatible`) and release `npm pack` sanity check (`pack:check`).

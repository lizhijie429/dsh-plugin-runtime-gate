# Changelog

## 0.1.0

Initial release (local implementation; not yet published to npm).

- **CLI** (`dsh-plugin-runtime-gate`): `verify`, `matrix`, `runtime`, `help`; exit codes 0 pass / 1 fail / 2 setup or usage / 3 inconclusive.
- **Runtime locator**: auto-detects npm `@deepseek-ai/dsh` packages, DeepSeek Harness Desktop executables and `dsh`/`dsh.cmd` shims; filters to `^0.3.0-rc.4`; supports Electron-as-Node invocation and `app.asar` anchors.
- **Isolated verification pipeline**: `npm pack` or tarball/installed-directory pack, temporary `DSH_HOME`, real `dsh plugin --profile headless add`, internal `dsh-runtime-gate-probe` dependency plus overlay, loopback Mock LLM Messages SSE server, real headless agent loop, workspace/loader/hook observations and cleanup.
- **Levels**: L0 manifest, L1 install/bundle/probe, L2 activation, L3 gate loop (7 hooks, `gate_probe` round-trip, workspace guard), L4 author-declared scenarios (`dsh-plugin-runtime-gate.config.json`), L5 `--full` clean uninstall.
- **Receipts & matrix**: deterministic `filesSha256`, SRI `tarballSha512`, canonical `receiptDigest`, `receipt.json`/`summary.md`, `matrix.json`/`matrix.md`, `matrix --merge`, JSON Schemas under `schema/`.
- **Local registry**: `$DSH_HOME/runtime-gate/registry.json`, tuple matching, `stale`/`aged`/status classification, `--register` / `--state-dir` / `--keep-history`.
- **DSH Host plugin**: bundle row `runtime-gate`; protected loopback settings API (`/runtime-gate/api`, `auth: 'required'`, `X-Runtime-Gate`, same-origin) with save/reset/config conflicts, explicit verify job control (409 concurrency, cancel), `autoVerify: 'on-stale'` opt-in, optional read-only `runtime_gate` tool.
- **Settings page**: localized `zh`/`en` `settings.section` (id `runtime-gate`, order 90) with status board, evidence summaries, staleness reasons, config editor, re-verify/cancel and copy-command actions.
- **Security/privacy**: positive-allowlist child environment, temporary DSH homes/workspaces, no user profile writes, receipt redaction, loopback-only Mock LLM.
- **Tests**: unit suites plus real-DSH integration fixtures (`hello`, `--installed`, `bad-hook`, `bad-file`, `crash`, `incompatible`) and release `npm pack` sanity check (`pack:check`).

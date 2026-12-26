# Receipt Consumer Contract (v1)

This document defines how external tools — review queues, listing checks, CI dashboards — should consume a `dsh-plugin-runtime-gate` receipt without depending on private implementation details.

`dsh-plugin-runtime-gate` is an **install/runtime evidence producer**. It is not a registry, not a provenance attestation service, not a signing authority, and not a listing or recall controller.

## 1. Stable envelope

A receipt is a JSON object matching [`schema/receipt.v1.schema.json`](../schema/receipt.v1.schema.json):

- `schemaVersion`: `1`
- `kind`: `dsh-plugin-runtime-gate/receipt`
- `receiptDigest`: `sha256:<hex>` over the canonical receipt content excluding `receiptDigest` itself.

`receiptDigest` is an **integrity checksum, not a signature**. Anyone can recompute it. Because it covers `startedAt`, `durationMs`, and runtime observations, it changes on every run and must not be used as a stable artifact identifier. Use `subject.filesSha256` / `subject.tarballSha512` for artifact identity and `receiptDigest` only to detect accidental modification of this particular receipt.

Receipts are sanitized before hashing: no absolute workspace/temp paths, environment values, or full system prompts. Diagnostics are truncated and token-redacted.

## 2. Artifact identity (`subject`)

| Field | Meaning | Stable across modes? |
| --- | --- | --- |
| `subject.name` | npm package name | yes |
| `subject.version` | package version | yes |
| `subject.enginesDsh` | raw `engines.dsh` declaration (or `null`) | yes |
| `subject.peerRanges` | declared DSH-related peer ranges (or `null`) | yes |
| `subject.manifestKind` | subset of `bundle`, `client`, `plain` | yes |
| `subject.fileCount` | number of files in the packed artifact | yes |
| `subject.sourceType` | `local-dir`, `tarball`, or `installed-dir` | mode-dependent |
| `subject.packedBy` | `npm-pack`, `provided`, or `direct` | mode-dependent |
| `subject.tarballSha512` | SRI (`sha512-<base64>`) of the exact tarball bytes that were verified | **no** for `installed-dir` |
| `subject.filesSha256` | deterministic digest of sorted relative paths + lengths + per-file SHA-256 | **yes** (same files -> same digest) |
| `subject.sourceGit` | `{commit, dirty}` for local directory inputs; `null` for tarball/installed inputs | directory-only |
| `subject.upgradeFrom` | previous artifact identity when `--from` was used | optional |

### Identity rules

1. **Exact published artifact identity**: compare `subject.tarballSha512` against npm `dist.integrity` (both use SRI SHA-512). This is valid only when the receipt came from the exact `.tgz` that was published or from `npm pack` output for the reviewed source.
2. **Content identity across modes**: use `subject.filesSha256`. A `verify --installed` run or a Host-triggered re-verification repacks the installed directory with deterministic tar metadata; its `tarballSha512` is a different, self-consistent repack digest, while `filesSha256` matches the same file contents.
3. **Do not compare** an `installed-dir` / `packedBy: "direct"` receipt's `tarballSha512` with the published npm tarball's `dist.integrity`. It will mismatch even when the file contents are identical.
4. `sourceGit` is recorded only for local directory inputs. Tarballs carry no embedded Git commit. If a review must pin source history, record the reviewed commit separately or verify a clean checkout with `--expect-git-head`.

## 3. Runtime tuple

`runtime` records the exact observation environment:

- `runtime.dshVersion`
- `runtime.platform`
- `runtime.arch`
- `runtime.nodeVersion` (may be `null` for non-headless failure paths)

`runner` records `{ name, version, profile: "headless", nodeVersion }` of the verifier itself.

The optional top-level `environment` records the non-secret policy choices that shaped the observation:

- `environment.pnpm`: `{ policySource: "isolated-default" | "cli", strictDepBuilds, allowBuilds }`
- `environment.install`: `{ timeoutMs, preferOffline, offline, storeMode: "default" | "explicit" }`
- `environment.hostServices`: `"none" | "web"`

A receipt speaks only for this exact tuple and environment. In particular, `build-script-blocked` with `policySource: "isolated-default"` is an inconclusive environment-policy boundary, not evidence that the plugin is incompatible with a profile that configures pnpm differently. An explicit `cli` policy that still blocks installation is a failure.
 When DSH version, plugin version, platform, or architecture changes, prior evidence is stale for the new tuple.

## 4. Outcome

- `verdict`: `pass` | `fail` | `inconclusive`
- `highestLevel`: `L0` | `L1` | `L2` | `L3` | `L4` | `L5`
- `declared`: `{ range, peerRanges, admitted, source, exempted?, exemption? }` — the official installer's admission result is kept separate from observed runtime results.
- `checks`: array of `{ id, level, status, code?, message?, evidence? }`. Install failures may include `evidence.diagnostics: { code?, excerpt?, source?, timedOut?, timeoutMs? }`, which is bounded and sanitized. Timeouts and recognized network error codes are reported as `inconclusive`; deterministic install errors such as `ERR_PNPM_FETCH_404` remain `fail`.
- `observations`, `warnings`, `summary`: compact observation data and human-readable warnings.

### Review expectation evidence

When `--expect-tarball-sha512`, `--expect-files-sha256`, or `--expect-git-head` is supplied, the receipt contains an `L0.expectations` check whose `evidence` includes:

```json
{
  "provided": { "tarballSha512": true, "filesSha256": false, "gitHead": false },
  "expected": {
    "tarballSha512": "sha512-...",
    "filesSha256": null,
    "gitHead": null
  },
  "actual": {
    "tarballSha512": "sha512-...",
    "filesSha256": "sha256:...",
    "gitHead": null
  },
  "mismatches": [],
  "matched": true
}
```

A passing `L0.expectations` check therefore binds the receipt to the exact reviewed values supplied to that run.

## 5. Advisory runs

`--advisory` (CLI, `verify` / `matrix`) and `advisory: 'true'` (GitHub Action) do **not** change the receipt: `verdict`, `highestLevel`, and `checks` stay truthful. They only make the process exit `0` after a normal verification receipt/matrix was produced with a `fail` or `inconclusive` verdict. Strict (non-advisory) runs keep their existing exit codes: a packaging failure still produces a `fail` receipt and exits `1`. In advisory mode, packaging/setup failures — including `L0.pack`, `upgrade-from-pack-failed`, and `companion-pack-failed` — are deliberately promoted to exit `2` even though their diagnostic receipt may still be written to `--out`; usage and runtime-resolution errors also exit `2`. `matrix --merge` requires every supplied path to exist and the final matrix to contain at least one valid receipt, otherwise it exits `2`.

Consumers must read `verdict` from the receipt; they must not treat a zero exit code from an advisory run as `pass`.

## 6. Recommended consumption flows

### Review-time pinning

1. Review the source commit and produce the exact publishable `.tgz` (or take the candidate tarball).
2. Compute `tarballSha512` / `filesSha256` (for example from npm metadata or a runtime-gate receipt).
3. In CI, run `verify <tarball> --expect-tarball-sha512 sha512-... --expect-files-sha256 sha256:...`.
4. Store the resulting receipt (or its CI artifact) with the review record. The receipt proves both the expected identity and the observed runtime result for that exact artifact.

### Listing-time comparison (owned by the listing/publish tool)

1. For each new version, fetch the published tarball identity and provenance (repository, commit, workflow) from npm / registry attestations.
2. Compare against the append-only reviewed commit list and reviewed artifact digests.
3. Attach the release's runtime-gate receipt as observed runtime evidence, matched by package name/version and `filesSha256` (or exact `tarballSha512` when the receipt came from the same `.tgz`).
4. Missing or unmatched provenance should be flagged by the listing tool. runtime-gate intentionally does not store review records, source repositories, workflow names, or npm provenance.

### Install-time re-check

- To observe an already-installed plugin, run `verify --installed <installedDir>` or trigger verification from the Host settings page. Compare the resulting `subject.filesSha256` with the reviewed content digest.
- The Host's `autoVerify: 'on-stale'` is opt-in and only re-verifies stale receipts that already exist. It is not an install blocker and does not verify never-verified plugins automatically.

### Re-review evidence

Attach the receipt JSON and, when relevant, the `matrix.json` produced by `matrix --merge`. Re-running the verification in CI should reproduce `subject.filesSha256` / `subject.tarballSha512` and the verdict for the same tuple; `receiptDigest` will differ per run because it binds timestamps and observations.

## 7. Explicit limits

- No npm provenance fetch or verification; provenance is external.
- No repository URL, workflow ref, reviewer identity, or review decision in the receipt.
- No shared registry or server; receipts are self-contained files.
- No automatic rollback, recall, listing block, or dist-tag management.
- No signature. Verify CI artifact provenance separately if authenticity matters.
- Not a security audit or sandbox; plugin code executes with the current user's permissions in the isolated temporary profile.

## 8. Compatibility policy

Receipt v1 evolves additively: new optional fields may appear inside existing free-form objects such as `checks[].evidence` without a schema version bump. Existing field names and meaning will not change within v1. Consumers should ignore unknown optional fields and always validate `schemaVersion` / `kind`.

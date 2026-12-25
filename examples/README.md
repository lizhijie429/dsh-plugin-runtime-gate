# Examples

- `dsh-plugin-runtime-gate.config.json` — copy to the root of your plugin as `dsh-plugin-runtime-gate.config.json` to opt into L4 author-declared scenarios.
- `advisory-review.yml` — example GitHub Actions workflow that builds the publishable tarball, runs Runtime Gate in advisory mode with pinned artifact digests, uploads the receipt evidence and prints the machine-readable identity outputs.

When verifying a `.tgz`, the same `package/dsh-plugin-runtime-gate.config.json` is read from inside the tarball automatically (an explicit `--config` still wins); any `profilePatch` must be a package-relative path inside the tarball. Top-level optional `activationWorkspaceChanges` declares activation scaffolding; keep those globs narrow because they relax the generic activation workspace check.

The sample assumes the plugin registers a `hello` tool. A scenario's `llm` array is the exact sequence of main-agent mock model turns: `{ "tool": "name", "input": {...} }` returns a `tool_use`, `{ "text": "..." }` ends the turn. `expect` is optional; unset fields are not asserted. Workspace paths are relative to the fresh temporary session workspace and matched with `*` / `?` globs.

A text-only scenario requires the four model hooks (`system-prompt/assemble`, `agent/pre-step`, `agent/request`, `llm/stream`); tool steps add the four tools hooks, and scripted built-in `write`/`edit` calls add `fs/write-intent`/`fs/edit-intent`.

Pure client plugins (`dsh.client` without a host `dsh.bundle` entry) are reported as `inconclusive` (`client-only-not-covered`) rather than pass; the headless gate does not render UI.


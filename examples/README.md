# Examples

- `dsh-plugin-runtime-gate.config.json` — copy to the root of your plugin as `dsh-plugin-runtime-gate.config.json` to opt into L4 author-declared scenarios.

The sample assumes the plugin registers a `hello` tool. A scenario's `llm` array is the exact sequence of main-agent mock model turns: `{ "tool": "name", "input": {...} }` returns a `tool_use`, `{ "text": "..." }` ends the turn. `expect` is optional; unset fields are not asserted. Workspace paths are relative to the fresh temporary session workspace and matched with `*` / `?` globs.

Pure client plugins (`dsh.client` without a host `dsh.bundle` entry) are reported as `inconclusive` (`client-only-not-covered`) rather than pass; the headless gate does not render UI.


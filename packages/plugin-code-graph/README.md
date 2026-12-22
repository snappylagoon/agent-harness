# @agent-harness/plugin-code-graph

Indexes reachable code folders into a per-family `bun:sqlite` (WAL + FTS5) graph store with content-addressed git worktree sharing, and registers the read-only `code_graph` navigation tool (`explore`, `impact`, `outline`, `status`).

This folder is shaped like a plugin repo so it can move to its own repository later (`docs/PLUGINS.md`).

## Plugins, seams and capabilities

- `code-graph`: injects `tools`; capability `contribute_tools`.

## Layout

| Path | Purpose |
|---|---|
| `package.json` | Package name, version and public exports. |
| `plugin.json` | Plugin manifest read by `@agent-harness/kernel`. |
| `src/index.ts` | Public entry. |
| `src/CodeGraph.ts` | Cordis plugin definition (`@agent-harness/plugin-code-graph/CodeGraph`). |
| `README.md` | This file. |

## Build a release

```bash
bun scripts/PluginRelease.ts packages/plugin-code-graph [--dry-run]
```

## Rules

- Import other packages only through their public entries.
- Do not import a relative path that leaves this folder.
- Never locate files with `import.meta.url`, `import.meta.dir` or `__dirname` (`docs/BUNDLE_CONTRACT.md`).

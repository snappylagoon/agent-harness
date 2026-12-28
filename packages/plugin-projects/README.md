# @agent-harness/plugin-projects

Declares the `projects` plugin (git project type detection) and re-exports the engine git, worktree and forge primitives from `@agent-harness/project-git` until the cutover.

This folder is shaped like a plugin repo. It can move to its own repo later. The plan is in `docs/specs/2026-12-18-core-community-plugins-plan.md`.

## Plugins, seams and capabilities

The code declares these plugins. See `src/` for the exact definitions.

- `projects`: injects `projectTypes`; no declared capability.

## Layout

| Path | Purpose |
|---|---|
| `package.json` | The package name, version and exports. |
| `plugin.json` | The manifest. The kernel reads it when it exists. Without it, the kernel derives a manifest from `package.json`. |
| `src/Detect.ts` | The plugin entry: registers the `coding` and `folder` project types. |
| `src/index.ts` | Thin re-exports of `Detect` and `@agent-harness/project-git`. |
| `README.md` | This file. |

## Release layout

A release is one folder:

- `plugin.json`: the manifest, with `entry` set to `index.js`.
- `index.js`: the bundled entry. Packages `@agent-harness/*` stay external.
- `styles.css`: optional. The script copies it when the folder has one (in the root or in `src/`).

## Build a release

```
bun scripts/PluginRelease.ts packages/plugin-projects [--dry-run]
```

The release goes to `dist/plugins/<id>/`. Use `--out <dir>` to change the base folder. `--dry-run` lists the files with no build and no write. The script prints one `sha256` line per file.

## Rules

- Import other packages only through their public entries.
- Do not import a relative path that leaves this folder.
- The plugin never sets its own trust or kind. The kernel derives the kind from the trust.

# Local extensions: profiles and plugins that exist on a few PCs only

Status: Built (steps l0 to l5; how it works is in [LOCAL_EXTENSIONS.md](../LOCAL_EXTENSIONS.md)). Step l6 (moving this PC's local files into `local/`) is done by hand in the main checkout, because a worktree holds tracked files only, and is not part of the repository.

## Why

One PC uses a plugin and a model profile that must never enter git history (a machine-local gateway plugin: login, OAuth, profile files). Today it works through two fragile tricks:

- `.git/info/exclude` hides the files. It is per clone: a new clone, a `git clean -fdx` or another PC loses them.
- Three tracked files had the plugin wired in (`Modules.ts`, `DesktopProfile.ts`, `plugins` exports in `packages/plugin-secrets/package.json`). Commit `802537af6` removed that wiring so a clean checkout loads. The machine now keeps the wiring as local edits with `git update-index --skip-worktree`. A merge that touches those files breaks it.

The repository needs a tracked, generic extension point, and one ignored folder that holds all machine-local material.

## Facts (checked in the code)

- The kernel loads a plugin row by module name. A name that is in `BUNDLED_MODULES` (`apps/agent-harness-api/src/Modules.ts`) is used as given; any other name goes to `loader.import(name)` (`packages/kernel/src/Boot.ts:984`). A compiled engine has no such path, so a local plugin must be bundled.
- The managed desktop engine runs with a cleared environment. The model profile is chosen at build time: `AGENT_HARNESS_MODEL_PROFILE=<name>` copies `config/profiles/<name>/model_labs.yaml` and `model_providers.yaml` into the engine bundle (`apps/agent-harness-app/scripts/ModelSource.ts`, `PrepareManagedDesktop.ts:56`). `profile.yaml` gives `default_model`.
- The engine plugin rows come from `config/plugins.desktop.yaml` through `desktopRows(dataDirectory, resourceDirectory)` (`apps/agent-harness-api/src/DesktopProfile.ts`). `resourceDirectory` holds the files copied at build time.
- The engine is bundled by `scripts/BuildSidecar.ts` (called from `PrepareManagedDesktop.ts` with `--record-inputs`). The preparation cache key (`cacheStep`) lists `extraEnv`, so a change of local code must change the key.
- The tracked `.gitignore` already ignores `/config/profiles/local-*/` and `/scripts/local/`. This plan keeps both working.
- The cleanup commit and the tests show the failure to avoid: a tracked file that names a file which is not tracked.

## Rules

1. No tracked file names a local plugin, profile or script. No tracked file imports from `local/` except through one stub (rule 4).
2. A clean checkout, with no `local/` folder, builds, runs and passes the golden tests with no change.
3. All machine-local material lives in `local/`, listed once in `.gitignore`. `local/` may be its own private git repo, cloned only on the PCs that need it.
4. Local plugin code imports only public package entry points (`@agent-harness/kernel`, `@agent-harness/plugin-secrets`, `@agent-harness/core`, and so on). If a local plugin needs an internal, that internal becomes a public export of its package (generic, no local name).
5. The profile that is active at build time decides which local plugins ship in the build. Other profiles' code is not bundled.
6. Local plugin code runs with the host's full authority, like the rest of the checkout. This plan adds no sandbox.

## Layout of `local/`

```
local/
  profiles/<name>/
    profile.yaml            default_model (as config/profiles/<name>/profile.yaml today)
    model_labs.yaml
    model_providers.yaml
    plugins.yaml            extra plugin rows for the desktop engine
    modules/<File>.ts       plugin code; registered as `@local/<name>/<File>`
  scripts/<script>.ts       run with `bun run local <script> [args]`
```

A profile name is searched first in `local/profiles/<name>/`, then in `config/profiles/<name>/` (the existing place). A `plugins.yaml` row names a local module as `@local/<name>/<File>`.

## Design

### Module registry (tracked)

`apps/agent-harness-api/src/LocalModules.ts` is tracked and exports `LOCAL_MODULES: Readonly<Record<string, object>> = {}`. `Modules.ts` spreads it into `BUNDLED_MODULES`. A clean checkout bundles an empty map.

When the engine is bundled, the build resolves `LocalModules.ts` to a generated file. A bundler plugin in `scripts/BuildSidecar.ts` does this when `local/profiles/<active profile>/modules/*.ts` exist. The generated file (in an ignored folder, `local/.generated/LocalModules.ts`) imports each module and exports `{ "@local/<name>/<File>": module }`. If no module exists, the plugin does nothing and the stub is used.

The preparation cache key gets a digest of the local module files and of the profile's `plugins.yaml`, so an edit rebuilds the engine.

### Profile rows (tracked)

`PrepareManagedDesktop.ts` copies `plugins.yaml` of the active profile to `engine/profile_plugins.yaml` (an asset, like `model_labs.yaml`). `desktopRows` reads `profile_plugins.yaml` from `resourceDirectory` when it exists and inserts its rows after the shipped rows. A row id that the shipped rows already use is an error (`profile_plugin_duplicate`), not a silent replace. `ModelSource.ts` searches `local/profiles/<name>` before `config/profiles/<name>`.

The non-Windows `PrepareSidecar.ts` path gets the same copy.

### Script runner (tracked)

`scripts/Local.ts`: `bun run local <script> [args]` runs `local/scripts/<script>.ts` with the same runtime and working folder. With no argument it lists the scripts. An unknown name or a missing `local/` prints one line and exits non-zero.

### Resolution outcomes

| Active profile | `local/profiles/<name>` | `config/profiles/<name>` | Result |
|---|---|---|---|
| none | - | - | shipped files; stub registry |
| `<name>` | found | any | local files; local modules bundled |
| `<name>` | missing | found | shipped profile files; stub registry |
| `<name>` | missing | missing | build fails: `model profile not found` (as now) |
| `<name>` | `plugins.yaml` names `@local/<name>/X`, no `modules/X.ts` | any | build fails: `local module not found: X` |

## Steps

| Step | Title | Depends on |
|---|---|---|
| l0 | Facts: how `BuildSidecar.ts` takes plugins; which internals of `plugin-secrets` a local login plugin needs (`Store`, `SecretStore` port) | none |
| l1 | Stub registry, the bundler plugin, the cache-key digest, `/local/` in `.gitignore`, a fixture-based test | l0 |
| l2 | Profile search order, `profile_plugins.yaml` asset, `desktopRows` merge, duplicate-id error | l1 |
| l3 | `scripts/Local.ts` runner and the `local` script in `package.json` | none |
| l4 | Public exports that a local secret-provider plugin needs, if l0 finds a gap | l0 |
| l5 | Docs (`docs/LOCAL_EXTENSIONS.md`, the Profiles part of `docs/MODELS.md`, indexes), the guard, CHANGELOG, this spec's status | l1, l2, l3, l4 |
| l6 | By hand: move this PC's local files into `local/`; remove the `skip-worktree` edits; `git init local` | l5 merged |

## Tests

- Registry: a fixture profile under a temporary `local/` gives the registry the expected keys; no `local/` gives an empty map (one test each).
- Resolution: one table test over the five rows above.
- `desktopRows`: shipped rows alone; shipped plus profile rows; a duplicate id fails. One behaviour per test.
- Cache key: an edit of a local module changes the key; an unchanged tree keeps it.
- Runner: lists scripts; runs one with arguments; unknown name exits non-zero.
- Guard (`tests/guards`): no tracked file contains an import path that starts with `local/` or a relative path into it, except `scripts/BuildSidecar.ts` and `scripts/Local.ts`; no tracked file contains a machine-local plugin name or `@local/`, except docs and tests of this feature.
- A clean checkout (no `local/`): the golden gate stays as green as before.

## Not now

- A sandbox or a permission model for local plugins.
- Loading local plugins in the compiled engine at run time, without a rebuild.
- Sharing `local/` between PCs (use a private git repo for it; the choice of remote is the owner's).
- Moving the existing `config/profiles/local-*` and `scripts/local/` material: both keep working.

## Decisions taken

- One `local/` folder, with its own git repo allowed, over more `.gitignore` patterns.
- The profile chosen at build time decides what ships (rule 5), over bundling every local plugin.
- A duplicate plugin row id is an error, not a replace.

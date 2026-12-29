# Local extensions

The `local/` folder holds profiles, plugin code and scripts that exist on a few PCs only. Git ignores it (`/local/` in `.gitignore`). A clean checkout has no `local/` folder and behaves as before.

## Why one folder

Some material must never enter the repository history: a company login plugin, its model profile, helper scripts. A per-clone exclude file is lost on a new clone or a `git clean -fdx`. One ignored folder is simple to keep and to back up. It may be its own private git repository: run `git init local` and add a remote of your choice. The main repository never tracks it.

## Layout

```
local/
  profiles/<name>/
    profile.yaml            default_model
    model_labs.yaml
    model_providers.yaml
    plugins.yaml            extra plugin rows for the desktop engine
    modules/<File>.ts       plugin code, registered as `@local/<name>/<File>`
  scripts/<script>.ts       run with `bun run local <script> [args]`
  .generated/LocalModules.ts   written by the build; do not edit
```

## Add a local profile

This example uses the fake name `acme`.

1. Create `local/profiles/acme/` with `profile.yaml`, `model_labs.yaml` and `model_providers.yaml` (the same format as `config/profiles/<name>/`, see [MODELS.md](MODELS.md)).
2. Write the plugin in `local/profiles/acme/modules/Login.ts`. It imports only public package entries, for example `@agent-harness/kernel` or `@agent-harness/core`. If it needs an internal, make that internal a public export of its package.
3. Add a row to `local/profiles/acme/plugins.yaml` that names the module:

   ```yaml
   plugins:
     - id: acme-login
       module: "@local/acme/Login"
       options: {}
   ```

4. Build with the profile: `AGENT_HARNESS_MODEL_PROFILE=acme bun run agha:prepare:windows:local`.

## Build-time profile rule

`AGENT_HARNESS_MODEL_PROFILE` decides which local plugins ship. A bundler hook in `scripts/BuildSidecar.ts` bundles `local/profiles/<active profile>/modules/*.ts`. Code of other profiles is not bundled. The hook writes `local/.generated/LocalModules.ts`, which imports each module and exports `{ "@local/<name>/<File>": module }`. The tracked stub `apps/agent-harness-api/src/LocalModules.ts` exports an empty `LOCAL_MODULES` map, and `Modules.ts` adds it to `BUNDLED_MODULES`. With no local module, the hook does nothing and the stub stays.

The preparation cache key includes a digest of the module files and of the profile `plugins.yaml`. An edit of either rebuilds the engine.

The build copies `plugins.yaml` to `engine/profile_plugins.yaml`. `desktopRows` adds these rows after the shipped rows of `apps/agent-harness-api/resources/plugins.desktop.yaml`. A row id that a shipped row already uses is an error (`profile_plugin_duplicate`). It never replaces the shipped row silently.

## Resolution

| Active profile | `local/profiles/<name>` | `config/profiles/<name>` | Result |
|---|---|---|---|
| none | - | - | shipped files; stub registry |
| `<name>` | found | any | local files; local modules bundled |
| `<name>` | missing | found | shipped profile files; stub registry |
| `<name>` | missing | missing | build fails: `model profile not found` |
| `<name>` | `plugins.yaml` names `@local/<name>/X`, no `modules/X.ts` | any | build fails: `local module not found: X` |

## Local scripts

`bun run local <script> [args]` runs `local/scripts/<script>.ts` with the same runtime and working folder. With no argument it lists the scripts. An unknown name, or a missing `local/` folder, prints one line and exits non-zero.

## Trust

Local plugin code runs with the full authority of the host, like the rest of the checkout. There is no sandbox and no permission model. Put only code you trust in `local/`.

## Guard

`tests/guards/LocalExtensions.test.ts` checks that no tracked file imports from `local/` (except `scripts/BuildSidecar.ts` and `scripts/Local.ts`), that no tracked file names a machine-local plugin, and that `@local/` appears only in this feature's docs, code and tests.

## Not now

- A sandbox or a permission model for local plugins.
- Loading local plugins in the compiled engine at run time, without a rebuild.
- Sharing `local/` between PCs (use a private git repository; the remote is your choice).
- Moving `config/profiles/local-*` and `scripts/local/`: both keep working.

Plan: [specs/2026-12-22-local-extensions-plan.md](specs/2026-12-22-local-extensions-plan.md).

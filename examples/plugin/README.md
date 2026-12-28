# Plugin example

A standalone external Agent Harness plugin using only the public `@agent-harness/plugin-sdk`
package (released as an installable folder) and the host Cordis peer. The default export of
`src/index.ts` is `definePlugin(...)`:

- `name: "example"` matches `plugin.json` `id` and the package id (`plugin-example`).
- `inject: ["hooks"]` waits for the host `hooks` registry service.
- `capabilities: [PluginCapability.HooksGate]` declares the `hooks_gate` capability; `plugin.json`
  lists the same set.
- `apply(ctx, options)` registers one `pre_tool_use` gate hook for the `bash` tool that blocks a
  command containing `options.blockedText` (default `rm -rf`) and returns no decision otherwise.
  `ctx.effect(() => stop)` removes the registration on disposal.

No engine package, workspace link, repository source path or `repo` condition is used.

| File | Purpose |
|---|---|
| `plugin.json` | Plugin manifest: id `example`, version `0.1.0`, capability `hooks_gate`, entry `src/index.ts`. |
| `package.json` | Package `plugin-example`: `@agent-harness/plugin-sdk` and `@deepseek-ai/cordis` peers, no dependencies. |
| `tsconfig.json` | Self-contained strict config, no `extends` or `paths`. |
| `src/index.ts` | The `definePlugin` definition and its `ExampleOptions`. |
| `disposable.test.ts` | Throwaway in-memory test of the definition, hook registration, handler decisions and disposal. |

## Dependency setup from released artifacts

Build the SDK release (from the repository root), or use any released `plugin-sdk` folder:

```sh
bun run build:sdks
# -> dist/sdks/plugin-sdk
```

Install that released folder instead of a registry or workspace range:

```sh
cd examples/plugin
bun add @agent-harness/plugin-sdk@^0.1.0 @deepseek-ai/cordis@^4.1.0 zod@^4.6.7 @modelcontextprotocol/sdk@^1.32.2
```

To work fully offline, copy the released folder to `node_modules/@agent-harness/plugin-sdk` and keep
the existing third-party copies beside it in `node_modules`: `@deepseek-ai/cordis` and its runtime
dependencies `@deepseek-ai/cosmokit` and `@standard-schema/spec`; add `zod`,
`@modelcontextprotocol/sdk` and `@types/react` (plus `csstype`) when you typecheck or use those
peer types. No repository `src` path, workspace link or network call is needed.

## Validate, test and build

Run from the repository root (with the released SDK installed in the example's `node_modules`):

```sh
bun apps/agent-harness-cli/src/bin.ts plugin validate examples/plugin
bun apps/agent-harness-cli/src/bin.ts plugin test examples/plugin --grant hooks_gate   # disposable kernel
bun apps/agent-harness-cli/src/bin.ts plugin build examples/plugin   # -> examples/plugin/dist/plugins/example
```

`plugin validate` runs the boundary lint offline: manifest identity and capability, peer ranges,
exports, imports and tsconfig containment. `plugin build` bundles `src/index.ts` to `index.js`
(`@agent-harness/*` stays external), sets `entry` to `index.js` in the release manifest and prints
one `sha256  <file>` line per file.

The disposable test runs against the installed SDK with `bun test` in this folder:

```sh
bun test disposable.test.ts
```

It needs no server, model, network or kernel: `mount()` passes an in-memory fake context to
`apply`, asserts the registered `plugin:example:example-guard` gate, calls its handler with sample
payloads and runs the recorded disposers.

## Empty-project walkthrough (verified 2026-12-28)

This walkthrough was run from a fresh empty folder against the released `plugin-sdk` folder and
offline copies of the third-party packages (no workspace links, no network, no package install).
In this checkout, use `bun <checkout>/apps/agent-harness-cli/src/bin.ts` wherever the command
below says `agha`.

Prerequisites: a working `agha`/`agent-harness` CLI (or Bun with this checkout's CLI entry), a
released `plugin-sdk` folder, and existing offline copies of `@deepseek-ai/cordis`,
`@deepseek-ai/cosmokit` and `@standard-schema/spec` (plus `zod`, `@modelcontextprotocol/sdk`,
`@types/react` and `csstype` if you typecheck or use those peer types). Keep them in the project's
`node_modules` (regular copies, not workspace links or symlinks).

```sh
mkdir my-project && cd my-project
agha plugin create example
cp <checkout>/examples/plugin/src/index.ts example/src/index.ts
# edit example/plugin.json: set "capabilities": ["hooks_gate"]

mkdir -p node_modules/@agent-harness node_modules/@deepseek-ai node_modules/@standard-schema
cp -RL <released-sdk> node_modules/@agent-harness/plugin-sdk
cp -RL <offline-copy>/@deepseek-ai/cordis node_modules/@deepseek-ai/cordis
cp -RL <offline-copy>/@deepseek-ai/cosmokit node_modules/@deepseek-ai/cosmokit
cp -RL <offline-copy>/@standard-schema/spec node_modules/@standard-schema/spec
# copy zod, @modelcontextprotocol/sdk, @types/react and csstype too if you typecheck

agha plugin validate example
agha plugin test example --grant hooks_gate
agha plugin build example
agha plugin install example/dist/plugins/example --dest installed
```

Verified results: `validate` returned `ok: true` with no diagnostics; `test` returned `ok: true`,
`status: "active"`, `grants: ["hooks_gate"]`, `disposed: true`; `build` wrote
`example/dist/plugins/example/{plugin.json,index.js}` with sha256 lines; `install` wrote
`installed/example/{plugin.json,index.js,.agh-install.json}` and returned
`module: "<project>/installed/example/index.js"`. The install result's `module` is the absolute
entry path for a user plugins-file row.

The installed artifact was exercised in a disposable kernel using the repository's
`@agent-harness/kernel` (`loadPluginsConfig` and `bootHarness`) with this user-owned plugins file
row (the CLI does not create or edit it):

```yaml
plugins:
  - id: example
    module: "/absolute/path/to/my-project/installed/example/index.js"
```

Without a grant, the installed plugin failed capability gate and registered no hook (default
closed). With an explicit test-only `hooks_gate` grant, the installed artifact mounted
`active` with `PluginTrust.User` (never bundled trust), registered
`plugin:example:example-guard`, blocked `rm -rf build` with
`example plugin blocked "rm -rf"`, left `bun test` alone, and unmounting removed the hook. The
installed entry resolved `@agent-harness/plugin-sdk` and Cordis from the fixture's own
`node_modules` copies (the copied released SDK files matched the release manifest hashes/sizes,
there were no symlinks, and the bundle kept the SDK import external with no repository or
workspace path).

Remove the row from your own plugins file yourself, then remove only this installed package:

```sh
agha plugin uninstall example --dest installed
```

Verified: `installed/example` was removed, a sibling `installed/keep.txt` remained, the source
project remained, and no user config file was created. `plugin uninstall` only removes a folder
with a valid `.agh-install.json` marker and matching `plugin.json` id; it refuses missing or
tampered markers and path escapes.

**Limits.** `plugin test` and `plugin dev` execute the plugin's local code in the CLI process;
validation runs first but is not a sandbox, so only run trusted plugins. `plugin install` accepts
a built single-entry release (`plugin.json` plus its entry, no `package.json`), refuses overwrites,
destination overlaps, symlinks and unsafe paths, and does not touch plugins files, `AGENT_HARNESS_CONFIG`,
grants or trust. There is no automatic host activation or discovery: you must add the plugins file
row and start or reload the host yourself, and capabilities stay default-closed until approved
through the host's existing grants flow. Multi-entry releases are refused by install
(`multi-entry-unsupported`) in this slice. The installed `plugin.json` has no `trust` or `kind`
field, and the install marker records only `schema`, `id`, `version`, `entry` and file hashes.

## Use

Mount the source entry (`src/index.ts`) in a local plugins file row, or the built/installed entry
(for example `installed/example/index.js` from the walkthrough, or
`dist/plugins/example/index.js`) with an absolute `module` path:

```yaml
plugins:
  - id: example
    module: "/absolute/path/to/example/index.js"
    options:
      blockedText: "DROP TABLE"
```

The path-loaded plugin receives no capability until the host grants `hooks_gate`. Optional row
options can change the blocked text. The gate blocks a `bash` call whose `tool_input.command`
contains `blockedText` with reason `example plugin blocked "<blockedText>"`; every other tool and
command gets no decision.

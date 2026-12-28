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
the SDK's peers (`@deepseek-ai/cordis`, `zod`, `@modelcontextprotocol/sdk`) and `@types/react`
beside it in `node_modules`; no repository `src` path or workspace link is needed.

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

## Use

Mount the source entry (`src/index.ts`) in a local plugins file row, or the built release entry
(`dist/plugins/example/index.js`) as a folder. The path-loaded plugin receives no capability until
the host grants `hooks_gate`. Optional row options:

```yaml
options:
  blockedText: "DROP TABLE"
```

The gate blocks a `bash` call whose `tool_input.command` contains `blockedText` with reason
`example plugin blocked "<blockedText>"`; every other tool and command gets no decision.

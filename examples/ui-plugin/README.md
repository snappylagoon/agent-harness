# UI plugin example

A standalone Agent Harness UI plugin using only the public `@agent-harness/ui-sdk` package
(released as an installable package) and the host React peer. Its layout follows the SDK's
`templates/module`: a contract 5 `app.sidebar.right` module entry named `example.panel`.
The SDK's `templates/composer` shows the contract 6 `chat.composer` alternative.

| File | Purpose |
|---|---|
| `ui.plugin.json` | Plugin manifest: id `example`, contract 5, one `module` entry `example.panel`. |
| `package.json` | Dependencies on the released `@agent-harness/ui-sdk` `0.1.0` and the host `react` `19.3.1` peer; no repository source import or workspace link. |
| `src/index.tsx` | `defineUiModule` factory using host components (`Card`, `Button`, `Badge`) and `api.theme`/`api.toast`. |

## Dependency setup from released artifacts

Build the SDK release (from the repository root, or use any released `sdks/ui-sdk` folder):

```sh
bun run build:sdks
# -> dist/sdks/ui-sdk
```

Install that released folder into this example instead of a registry or workspace range:

```sh
cd examples/ui-plugin
bun add file:../../dist/sdks/ui-sdk
# react@19.3.1 is the host peer (already listed in package.json)
bun install
```

To work fully offline, copy or link the released `dist/sdks/ui-sdk` folder to
`node_modules/@agent-harness/ui-sdk` and keep the existing `react` `19.3.1` peer beside it;
the release's own `package.json` declares its `@types/react` and `typescript` dependencies.
No repository source path is imported, and no workspace package resolves this example.

## Build and typecheck

```sh
bun run build
# or: bun node_modules/@agent-harness/ui-sdk/src/BuildCli.ts .
```

The released build CLI bundles `src/index.tsx` to `module.js` (and `module.css` when the
source imports CSS), then typechecks it against the released SDK using the local
`typescript/bin/tsc` resolved from the installed SDK. It needs no network, never runs
`bun x`, and never downloads a compiler; a missing local compiler is reported as
`problem: typescript compiler is missing`. Any problem prints as `problem: ...` with exit 1.

## Host React identity

Before the first entry renders, the host installs one object:

```ts
globalThis.__AGENT_HARNESS_UI__ = { contract, react, jsxRuntime, ui, api };
```

`buildUiModule` rewrites `react`, `react/jsx-runtime`, `react/jsx-dev-runtime` and
`@agent-harness/ui-sdk` to reads of that host object. The built `module.js` therefore has
no bundled React and uses the host's one React identity (hooks, JSX runtime and component
set such as `Button`, `Card`, `Badge`). Do not import `react-dom`, `@agent-harness/client-sdk`,
`@tauri-apps/*` or Node modules in a module: the build refuses them.

## Use

Build `module.js`, then install the folder in the host's UI plugin workspace with
`ui_plugin_write` op `install` (or `agha ui plugins install`) on a host with contract 5 or
newer and the `app.sidebar.right` slot. The module's default export is the factory returned
by `defineUiModule`.

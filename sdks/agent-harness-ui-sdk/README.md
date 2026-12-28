# @agent-harness/ui-sdk

The SDK of a browser UI module in Agent Harness: the types and the host-supplied components a
module imports, `defineUiModule()`, the module builder (`buildUiModule`), its Bun build CLI,
declaration generation and the `module`/`composer` templates. It is optional for consumers of
`@agent-harness/client-sdk`: nothing here imports the client SDK, the engine or the desktop UI.

## Host React identity

Before the first module entry renders, the host installs one object:

```ts
globalThis.__AGENT_HARNESS_UI__ = { contract, react, jsxRuntime, ui, api? };
```

The root entry reads its components from `ui` (and throws `@agent-harness/ui-sdk was used outside
the host: __AGENT_HARNESS_UI__ is not installed` before the host installs it). `buildUiModule`
rewrites `react`, `react/jsx-runtime`, `react/jsx-dev-runtime` and `@agent-harness/ui-sdk` to reads
of that host object, so a built `module.js` never bundles a second React and one React hooks
dispatcher serves the app and every module. `react` is a peer dependency (the host's copy);
`@types/react` is a dependency for the declarations and TypeScript, and `typescript` is a
dependency because the build CLI typechecks with `bun x tsc`.

## Entrypoints

Every explicit entry is installable ESM with a matching `.d.ts` declaration (released under
`lib/`, outside `src/`):

| Export | Runtime | Purpose |
|---|---|---|
| `.` | browser-safe | `defineUiModule`, every `UI_SDK_COMPONENTS` component (`Button`, `Card`, `Input`, ...) and the module API types (`UiPluginApi`, `UiComposerApi`, `UiChatApi`, `UiPaneApi`, `UiModuleFactory`, `UiModuleProps`, `UiComponent`, `PluginStore`, `ScopedClient`, `UiHostObject`, ...). No runtime import of React, Node or Bun; it only reads the host object. |
| `./Factory` | browser-safe | `defineUiModule(factory)`, the identity helper for a module factory. |
| `./Components` | browser-safe | `UI_SDK_COMPONENTS`: the component names the host object provides. |
| `./Build` | Bun | `buildUiModule({ entry, outDir })`: builds one module to `module.js` (and `module.css`) with the host-React shim, rejects client SDK, Tauri, `react-dom` and Node imports, and returns the JS path, bytes and hash. |
| `./BuildCli` | Bun | `resolveUiBunExecutable(env?)`, `UI_BUN_ENV` and `buildAndTypecheckUiModule(folder, options?)`: the child-process build and typecheck used by `bun <sdk>/src/BuildCli.ts <folder>`. It prints `problem: ...` lines. |
| `./Declarations` | Bun | `uiSdkDeclarations()` (the one-file public `sdk.d.ts` for a scaffolded plugin) and `uiSdkTypeSources()`. |
| `./Template` | Bun | `UI_SDK_DIR_ENV` (`AGENT_HARNESS_UI_SDK_DIR`), `uiSdkRoot()`, `uiModuleTemplateDir()`, `uiComposerTemplateDir()`, `uiSdkIndexSource()`, `uiModuleBuildCli()`, `UI_MODULE_PROBLEM_PREFIX`, `UI_MODULE_SOURCE_ENTRIES` and `UI_SDK_DECLARATION_FILE`. |
| `./Members` | Bun | `membersOfSdkType`, `sdkExportNames` and `sdkHint`: the member and export hints shown under typecheck errors. |

## Templates and building a module offline

`templates/module` is a contract 5 `app.sidebar.right` starter and `templates/composer` is a
contract 6 `chat.composer` starter. A module folder has `ui.plugin.json`, `package.json` (depending
on the released `@agent-harness/ui-sdk` version) and `src/index.tsx`.

`uiModuleBuildCli()` resolves `<sdk>/src/BuildCli.ts`; run it with Bun from the plugin folder:

```sh
bun node_modules/@agent-harness/ui-sdk/src/BuildCli.ts .
```

It builds `module.js` (and `module.css`) from `src/index.tsx` or `src/index.ts`, then typechecks
against `<sdk>/src/index.ts` by resolving the declared `typescript` dependency's local
`node_modules/typescript/bin/tsc` upward from the SDK folder and running it directly with Bun. It
never runs `bun x` or downloads/auto-installs a compiler: if the local TypeScript compiler is
absent, the build fails with a `problem: typescript compiler is missing` line. With the package
dependencies installed, and the host React peer present, this needs no network, no running engine
and no repository checkout. A compiled sidecar reads the same template and build script from
`AGENT_HARNESS_UI_SDK_DIR` instead of the package's own folder.

## Release

`bun scripts/UiSdkRelease.ts [out]` (or `export async function releaseUiSdk(out)` in
`scripts/UiSdkRelease.ts`) writes the installable package to `dist/sdks/ui-sdk` by default:

| Path | Purpose |
|---|---|
| `package.json` | `type: "module"`, explicit `exports` for the entries above (`types` + `default`), dependencies `@types/react` and `typescript`, peer dependency `react`. No `@agent-harness/*` dependency and no `workspace:` range. |
| `lib/*.js`, `lib/*.d.ts` | The bundled ESM entry and its complete declarations for each explicit export, outside `src/` so aggregate release validation accepts them. The browser-safe entries have no runtime imports; the Bun entries keep only Node/Bun builtins and the external `react` runtime. The compiled modules' parent is the package root, so the unchanged template helpers resolve `templates/`, `src/index.ts` and `src/BuildCli.ts`. |
| `lib/index.ts` | The public type source copy `Members` reads beside its compiled module. |
| `src/index.ts` | The public type source `uiSdkDeclarations()` and the build CLI typecheck read; its factory import points at the compiled `lib/Factory.js`. |
| `src/BuildCli.ts` | The executable launcher `uiModuleBuildCli()` points at; it delegates to the released `lib/BuildCli.js` and `lib/Template.js`. |
| `templates/{module,composer}` | The plugin templates with their `@agent-harness/ui-sdk` dependency pinned to the released version. |
| `README.md` | This guide. |

## Rules

- Import browser code through `.` (or `./Factory`, `./Components`): those entries are browser-safe
  and never depend on Node, Bun or a bundled React.
- Import `./Build`, `./BuildCli`, `./Declarations`, `./Template` or `./Members` only from Bun tooling,
  never from a module that runs in the browser.
- Do not bundle React: the host installs the one React identity in `__AGENT_HARNESS_UI__`.
- Released artifacts must not resolve workspace packages, `.ts` specifiers or repository paths;
  `tests/scripts/UiSdkRelease.test.ts` verifies an isolated browser consumer and an offline template
  build/typecheck from the released package.

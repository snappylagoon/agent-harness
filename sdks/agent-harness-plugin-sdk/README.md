# @agent-harness/plugin-sdk

The SDK of an engine plugin: the kernel surface (`Service`, `definePlugin`, `Context`,
`PluginCapability`, `registerHook`, `registerAssignmentOptions`, `IClockService`, `IPlugin`,
`IToolCall`, `IToolEntry`, `IHookLookups`), the Wave 2 authoring surface for agents, commands,
skills, prompts and project types (the entry/registry types, `LastGoodSet`, `watchFiles`,
`AgentScope`/`AgentDefinition`/`parseAgentYaml`/`checkAgent`/`agentToYaml`, the command
enums and entries, `OPERATIONS`/`OPERATION_PROMPT_IDS`, `AiPrompt`/`AiPromptSchema`/`Prompts`,
`AiSkill`/`AiSkillSchema`/`aiSkillInvoke`/`aiSkillRender`, `ProjectRepoKind` and the skill
origin/reference/service types, plus the narrow Git runner/probe/remote helpers used by project
types), a few leaf helpers from `core` and `agent`
(`assertNever`, `yamlText`, `ISSUE_WRITE`, `IssueState`, `holdsSecrets`, `SEARCH_SKIPPED`,
`HookDecisionKind`) and the clock seam (`SystemClock`, `ManualClock`) a plugin imports to author a plugin.

A plugin imports this package only, instead of `@agent-harness/kernel`, `@agent-harness/core` and
`@agent-harness/agent` directly. It re-exports the public names of those entries; `Service` and
`Context` are the same values the kernel gets from `@deepseek-ai/cordis`, so a plugin and the host
share one Cordis runtime. The released declarations also augment `Context` with the registry
services a plugin injects (`tools`, `skills`, `agents`, `commands`, `prompts`, `userPrompts`,
`projectTypes` and `userPromptsWorkspace`), so `definePlugin({ inject: ["agents"], apply(ctx) { ... } })`
typechecks against the same `Context` the host provides.

## Layout

| Path | Purpose |
|---|---|
| `package.json` | The package name, version and exports. |
| `src/index.ts` | The entry: the re-exports. |
| `src/Wave4.ts` | Extractor protocol, provider/seam vocabulary and host seams from the narrow Authoring entries. |
| `src/Providers.ts` | Provider-free client/contract entry and the host-limit setter exports. |
| `src/HostLimits.ts` | Host-injected limit binders (`configureHostLimits`); fails closed before bootstrap. |
| `Wave4Declarations.ts` | Self-contained Wave 4 declarations appended to the released declarations. |
| `ProviderDeclarations.ts` | Provider contract declarations derived from the engine types without executing them. |
| `src/Wave6.ts` | Type-only Agent, MCP and Script Tools contracts and host bindings (including `createToolInputValidator`). |
| `scripts/PluginSdkWave6Declarations.ts` | Standalone Wave 6 declarations derived from the engine types. |

## Wave 4 extractor, provider and seam surface

The SDK also publishes the Wave 4 engine primitives from the public Authoring entries:
the extractor protocol (`FileExtractionCode`, `FileExtractionError`, `FileExtractors`,
`DEFAULT_FILE_LIMITS`, `bareMediaType`, `registerWorkerExtractors`, `workerExtractorFor`,
`asExtractionError`, `startExtractWorker` and the extractor types), the provider-free
client and wire contracts (`AiClient`, `InMemoryCatalogue`, `AiTurnSchema`, model
settings/capability helpers, protocol constants and the provider/seam types), and the
host seam contracts (`OwnerOnly`, `canConfigureTypes`, `projectAllowed`,
`MemoryEmbeddingSchema`, `LocalFileStore`, `MemoryFileStore`, `S3FileStore`,
`LocalTraceStore` and the service interfaces). The released declarations augment
`Context` with all seam services (`access`, `embedding`, `screen`, `traceStore`, `files`,
`extractors`, `tenant` and `localTranscriber`).

Worker startup is opt-in: importing the SDK installs no message handler and starts no
worker. A packaged worker entry calls `registerWorkerExtractors` followed by
`startExtractWorker` explicitly. Plugin implementations are never imported by the SDK;
the release keeps Cordis as its only non-builtin external and contains no AWS, ORM,
Boot or browser runtime.

`setDefaultRunningDelegates` and `setMaxModelStreams` keep the engine setter identities in
plain development. A released SDK bundle has its own module identity, so the host
supplies the real setters once through `configureHostLimits({ setDefaultRunningDelegates,
setMaxModelStreams })`; before that the released setters throw. Every released copy keeps
its own bindings and never maintains a second limit state.

## Wave 5 Data and Tools contracts

The SDK also publishes type-only Wave 5 contracts for the Data and Tools plugins:
the data manifests, lifecycles, vectors, filters, reactions, records and
repository ports, the tool invocation/spec/outcome contracts, and the
`DataHostBindings`, `ToolsHostBindings` and `PluginServiceBindings` interfaces.
They are erased from the runtime bundle: importing the SDK still constructs no
services, repositories, schemas, tool runtimes or factories. The host injects
the real values and factories through `configureDataBindings` and
`configureToolBindings`; the SDK keeps those implementations out of its runtime.
Missing type-only leaves are exposed through the narrow `agent/Authoring` and
`sessions/Authoring` entries, with no new runtime exports. The emitted
declarations inline the engine contracts and refer to the public `zod` type peers
for schema inference.

## Wave 6 Agent, MCP and Script Tools contracts

The Wave 6 contracts are type-only and erased from the runtime bundle. They
publish the host binding surfaces for Agent (`AgentHostBindings`, including
`createToolInputValidator`), MCP (`McpHostBindings`) and Script Tools
(`ScriptToolsHostBindings`), plus their structural seams and engine helper
types. The host supplies the actual constructors, schemas, scrubbers, tool
runtimes, script runner and turn-tool registration; the SDK never imports a
plugin implementation. The emitted declarations add the `turnTools` and
`versions` service keys, preserve the public MCP client type as a declared
peer, and add `@agent-harness/script-runner` as a workspace dependency for the
type-only contracts.

## Release

`bun run build:sdks [--out <dist-dir>]` (`scripts/SdkRelease.ts`) releases the three public SDKs with one coordinated
version (currently `0.1.0`) and writes this SDK to `dist/sdks/plugin-sdk` plus the shared `dist/manifests/compatibility.json`
(coordinated version, host contract, peers, per-file SHA-256 and aggregate integrity; docs/RELEASING.md, "SDK releases").
The aggregate calls `runRelease(out)` in `scripts/PluginSdkRelease.ts`; the legacy `bun run build:plugin-sdk`
(`bun scripts/PluginSdkRelease.ts [out]`) still writes one folder to `dist/plugin-sdk`. Both write:

| Path | Purpose |
|---|---|
| `index.js` | The bundled entry. Cordis stays external; the kernel surface and clock seam are inlined. |
| `index.d.ts` | The self-contained declarations. Only the public `@deepseek-ai/cordis` runtime peer and the public `zod` and `@modelcontextprotocol/sdk/client/index.js` type peers are imported; the kernel and core shapes are inlined so the consumer never resolves the private engine packages. |
| `package.json` | `exports["."]` resolves `types` to `index.d.ts` and `default` to `index.js`. Cordis, `zod` and `@modelcontextprotocol/sdk` are declared peer dependencies. |

All 33 official plugins pass isolated compilation against the released declarations (`bun scripts/PluginSdkTypesCheck.ts`;
the post-3G run `work/wave3g-plugin-sdk-types-check.log` ended exit 0 at 2026-12-28T10:20:44Z with 33 consumers). Releasing is
offline: Bun and the checkout's installed dependencies only; no `bun x`, network access, download or install runs.

## Rules

- Import only through the public entry (`.`).
- Do not bundle `@deepseek-ai/cordis`: the host owns the one Cordis runtime.
- The declarations must stay self-contained: re-export `Service` and `Context` from Cordis, retain public Zod and MCP type peers, and inline every other public shape. `tests/guards/PluginSdk.test.ts` enforces this and typechecks the official Clock, Wave 2/3/4/5 and Wave 6 consumer sources against the released declarations.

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

## Release

`bun scripts/PluginSdkRelease.ts` (or `runRelease` in `scripts/PluginSdkRelease.ts`) writes one folder:

| Path | Purpose |
|---|---|
| `index.js` | The bundled entry. Cordis stays external; the kernel surface and clock seam are inlined. |
| `index.d.ts` | The self-contained declarations. Only `@deepseek-ai/cordis` is imported; the kernel and core shapes are inlined so the consumer never resolves the private engine packages. |
| `package.json` | `exports["."]` resolves `types` to `index.d.ts` and `default` to `index.js`. Cordis is a peer dependency. |

## Rules

- Import only through the public entry (`.`).
- Do not bundle `@deepseek-ai/cordis`: the host owns the one Cordis runtime.
- The declarations must stay self-contained: re-export `Service` and `Context` from Cordis, and inline every other public shape. `tests/guards/PluginSdk.test.ts` enforces this and typechecks the official Clock source against the released declarations.

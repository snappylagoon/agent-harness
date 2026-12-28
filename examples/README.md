# Examples and development tools

Programs that run on top of the packages, importing them by name exactly as a repository outside this one would. All run
with `bun examples/<File>.ts` from the repository root. The ones that call a real model are off every test run.

| File | What it is | Needs |
|---|---|---|
| `minimal-cli.ts` | The smallest CLI on the packages: a scripted model, one tool (`get_weather`), the answer on stdout. Copy it as a starting point. `bun run example:minimal [city]`. Run by `tests/bdd/Consumers.bdd.test.ts`, so it cannot rot. | nothing |
| `consumer-init.ts` | Prepares a consumer project in another folder (package.json with this checkout's packages as workspaces, tsconfig, `src/main.ts`). `bun run consumer:init <dir> [--packages core,agent,...]`. See docs/PACKAGES.md. | nothing |
| `Kernel.ts` | Boots the plugin kernel from a plugins file (default `config/plugins.yaml`) with watching on, and logs every reload and sync. `bun run kernel [file] [--no-watch]`. | nothing |
| `LiveAgent.ts`, `LiveTools.ts`, `LiveBedrock.ts`, `LiveOllama.ts` | Smoke runs of the agent, its tools (approvals, a failing tool, the builtin file tools on `fixtures/`) and the Bedrock and Ollama bindings against a real model. | a model (Ollama, or AWS credentials) |
| `LiveSession.ts` | Durability demo: two OS processes share one store; process 2 resumes the session process 1 started (`first`, then `resume`). | a model |
| `LiveEscalation.ts` | The host process of the approval-escalation scenario: one turn down a chain of sub-agents, the write waits as a stored ask that a person in another process answers. Started by `tests/bdd`. | a model for the live feature; scripted for the fake one |
| `LiveHarness.ts` | One turn through a chosen harness (`agent-harness`, `claude_code`, `pi`) on a chosen model. | a model, the CLIs for `claude_code` and `pi` |
| `ProbeModels.ts` | Calls every keyed model of `config/model_providers.yaml` once and says which this account can use. | AWS credentials |
| `ImportOpenRouter.ts` | Prints a model card and an offering, in the shape of the two model files, from OpenRouter's public catalogue (docs/MODELS.md). | network (no key) |
| `GenModelsFeature.ts` | Writes `tests/bdd/features/live/models.feature` from the model catalogue (`bun run gen:models-feature`). | nothing |
| `WithPostgres.ts` | Runs a command against an embedded PostgreSQL that lives as long as the command: `bun examples/WithPostgres.ts bun test tests/sessions`. | nothing |
| `FlakeLoop.ts` | Runs `bun test` N times, optionally several at once and under CPU load, and prints which tests failed how often: `bun examples/FlakeLoop.ts --runs 5 --parallel 3 --load 22`. See docs/TESTING.md, "Timing sensitivity". | nothing |

## Standalone examples

Three self-contained examples use only released SDK folders (no repository workspace link, source path or `repo` condition).
Each folder README has the full steps:

| Example | What it shows | Needs |
|---|---|---|
| [client](client/README.md) | The released `@agent-harness/client-sdk` (`.` and `./testing`): `createLocalClient` over `createFakeLocal`, `createClient` over an injected offline `fetch`, and a typed `AgentError`; no server, model or network | The released `dist/sdks/client-sdk` folder (build with `bun run build:sdks`, or `bun scripts/ClientSdkRelease.ts`) and `zod ^4.6.7` copied into the example's `node_modules`; run `bun main.ts` in `examples/client`; typecheck with `tsc --noEmit` against the released declarations |
| [plugin](plugin/README.md) | A standalone external plugin using only the released `@agent-harness/plugin-sdk` and Cordis: `definePlugin` with a `hooks_gate` `pre_tool_use` bash gate, plus `plugin validate`, `plugin test`, `plugin build` and a disposable in-memory test | The released `dist/sdks/plugin-sdk` folder (from `bun run build:sdks`) installed at `node_modules/@agent-harness/plugin-sdk` with its peers `@deepseek-ai/cordis ^4.1.0`, `zod ^4.6.7`, `@modelcontextprotocol/sdk ^1.32.2` and `@types/react` beside it (dev `@types/bun`, `typescript`); no server or model; run `bun test disposable.test.ts` in `examples/plugin` and `plugin validate`/`plugin test --grant hooks_gate`/`plugin build` from the repository root; the built release lands in `dist/plugins/example` and a host mounts it only after granting `hooks_gate` |
| [ui-plugin](ui-plugin/README.md) | A contract 5 `app.sidebar.right` UI module (`example.panel`) built with the released `@agent-harness/ui-sdk` (`defineUiModule`, host `Card`/`Button`/`Badge`, `api.theme` and `api.toast`) | The released `dist/sdks/ui-sdk` folder (from `bun run build:sdks`) at `node_modules/@agent-harness/ui-sdk` plus the host `react 19.3.1` peer and the SDK's declared `@types/react` and `typescript` dependencies; build offline with `bun run build` in `examples/ui-plugin` (`bun node_modules/@agent-harness/ui-sdk/src/BuildCli.ts .`, no `bun x`, no network); install the built `module.js` folder with `ui_plugin_write` op `install` or `agha ui plugins install` on a host with contract 5 or newer and the `app.sidebar.right` slot |

`fixtures/` is the folder the builtin file tools read in `LiveTools.ts`. Files named `.live-*` here are scratch databases of the
live runs and are git-ignored.

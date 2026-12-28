# Packages

The repository is a Bun workspace over `packages/*`, `apps/*`, `sdks/*`, `plugins/*` and `tooling/*`. Engine libraries and the
official plugin packages live under `packages/` for now, composition roots under `apps/`, the public SDKs under `sdks/` and plugin
lint under `tooling/`. There is no build step for source consumers and no registry: each `package.json`
`exports` points straight at TypeScript source, and consumers run on Bun. The three public SDKs also have offline release
producers that write installable package folders with JavaScript and declarations (docs/RELEASING.md, "SDK releases"). `tests/` (the BDD and unit suites),
`examples/` and `config/` stay at the repository root and import the packages by name.

## The packages

| Package (`@agent-harness/...`) | Holds | Depends on (siblings) |
| --- | --- | --- |
| `core` | ids, messages, the model client and its bindings (Bedrock, ...), the model catalogue and its two files (`models/File.ts`), pricing (`models/Pricing.ts`), tracing, `operations/` (classify, summarize, ...), `Identity.ts` (`HARNESS_NAME`, the one place the project name is spelled) | `protocol` (only the `Never` entry: `assertNever`, `ignoreUnknown`), `openrouter` (the chat wire shapes the provider converters in `converters/` target) |
| `agent` | the agent and its turn engine (`Agent`, `Run`, `Turn`, `engine/`, `default/`, `events/`, `records/`, `harness/`), the tool layer (`tools/`: contracts, router, MCP, sandbox) and `skills/` | `core`, `openrouter`, `protocol` |
| `harnesses` | the Claude Code, Pi and Codex CLI bindings and the local model gateway (Anthropic, OpenAI Chat and OpenAI Responses codecs; `docs/MODEL_GATEWAY.md`). **Experimental:** the gateway and the Pi and Codex bindings ([EXPERIMENTAL.md](EXPERIMENTAL.md)) | `acp`, `agent`, `core` |
| `sessions` | session services, records, the ports (repositories, `ISessionUnitOfWork`) and the session graphs; storage-agnostic | `core`, `agent`, `project-git` |
| `storage` | storage contracts (`IStorage`, `openStorage`, capabilities, `Json`) and the MikroORM entities, repositories and dialect helpers every driver reuses (`orm/mikro`); no database driver | `agent`, `core`, `event-bus`, `sessions` |
| `kernel` | the plugin kernel (Cordis based registry, loader, hot reload) | `core`, `protocol` (the `Never` entry: `assertNever`) |
| `protocol` | the transport-neutral, browser-safe contract of the API: the 106 methods as zod schemas, wire types, the error table, the WebSocket messages and feed events, the case mapping and the OpenAPI and JSON Schema generators (docs/PROTOCOL.md), and `Never` (`assertNever`, `ignoreUnknown`: the one home of the exhaustive-`switch` helper, tiny and browser-safe, so `core` re-exports it and the client SDK, hence the app, reaches it); a library, no server | none (third party only: zod) |
| `storage-mikro-libsql` | libSQL driver (`@mikro-orm/libsql`), the default store | `storage` |
| `openrouter` | the OpenRouter API shapes as zod schemas, generated from a vendored, pruned copy of OpenRouter's OpenAPI spec (docs/OPENROUTER_API.md); a library, browser-safe; `core` imports it (`converters/`) | none (third party only: zod; `@hey-api/openapi-ts` is a dev dependency) |
| `event-bus` | the event envelope and `EventType` table, `matchTopic`, the `Bus` interface, `MemoryBus` and the durable consumer runner (docs/EVENT_BUS.md); a library, no storage yet | none (no dependency) |
| `notifications` | the notification service (docs/specs/EVENT_BUS_PLAN.md, 3.6): rules table, channels (the inbox and the hook-up point for extra ones), per kind and channel preferences, de-duplication and coalescing, the in-memory presence registry and the one-client OS rule; a durable consumer of the bus; a library, the host mounts it | `agent` (kinds and titles), `event-bus`, `protocol`, `storage` (the `INotificationRepository` port, types only) |
| `webhooks` | outbound webhooks (docs/WEBHOOKS.md): Standard Webhooks signing, the SSRF URL guard, one delivery, the retry schedule and `WebhookService` (a durable bus consumer per subscription); a library, the host mounts it | `core`, `event-bus`, `storage` (types) |
| `plugin-models` | model catalogue plugins (`Catalogue`, `Inline`, `Entry`, `Files`, `ModelsFiles`, `CatalogueEdit`, `ConnectionTest`, `Register`, `Tools`) and the catalogue entry helpers | `plugin-sdk` |
| `plugin-providers` | model providers (`Anthropic`, `Bedrock`, `Google`, `Local`, `Ollama`, `Openai`, `Openrouter`, `Fake`, `Stress`) with `Connection`, `Serve`, `Entry`, `Resolve` (`registryClient`, `resolveModel`) and `ScriptedChat` | `plugin-sdk` |
| `plugin-harnesses` | harness plugins (`AgentHarness`, `Antigravity`, `ClaudeCode`, `Codex`, `Grok`, `Pi`) and the `Router`; `Pi` and `Codex` are experimental | `plugin-sdk` |
| `plugin-tools` | tool plugins (`AgentTalk`, `Assignments`, `Builtin`, `DelegateTalk`, `Delegates`, `Files`, `Issues`, `Local`, `Memory`, `Timers`, `Worktrees`) and `Runtime` | `plugin-sdk` |
| `plugin-skills` | skills from folders, authored skills and the bundled internal skills (`Directory`, `Authored`, `Internal`) | `plugin-sdk` |
| `plugin-agents` | the agents catalogue: the `agents-directory` plugin (`*.agent.yaml` of the shipped, user, project and bundle scopes into the `agents` registry) and the resolve, write and export helpers (`Resolve`, `Write`, `Export`; docs/AGENTS.md) | `plugin-sdk` |
| `plugin-mcp` | MCP servers (docs/MCP.md): `Servers`, `Manager`, `Install`, `History`; declared in the plugins file, connected by a person, shipped by a bundle; their tools in the `tools` registry as `<server>___<tool>`, the `/mcp:*` commands | `plugin-sdk` |
| `plugin-data` | the `data` plugin: `ctx.data`, collections, files, vectors, consent (docs/PLUGIN_DATA.md) | `plugin-sdk` |
| `plugin-notes-data` | the example plugin `notes-data`: a `notes` collection (docs/PLUGIN_DATA.md, "Example: notes-data") | `plugin-sdk` |
| `plugin-marketplace` | plugin bundles (skills, commands and agents in one folder, `Bundles`) and the marketplace that installs them (`Marketplace`, `Admin`, `CommunityState`, `Engine`, `Imports`, `Store`, `Zip`; docs/MARKETPLACE.md) | `plugin-sdk` |
| `plugin-ui` | the `config/ui/` directory plugin, UI plugin store and authoring tools (`Directory`, `Plugins`, `Tools`, `Store`, `Check`, `Scaffold`, `Docs`; docs/specs/UI_SLOTS.md) | `plugin-sdk` |
| `plugin-commands` | built-in command domains (`Client`, `Debug`, `Files`, `Memory`, `Models`, `Sessions`, `Turns`), argument parsing (`Arguments`) and the pure command resolver (`Resolve`; docs/COMMANDS.md) | `plugin-sdk` |
| `plugin-prompts` | operation and user prompt directories, prompt tools and shipped user prompt examples (`Directory`, `Tools`, `UserDirectory`, `UserExamples`) | `plugin-sdk` |
| `plugin-projects` | the built-in project types `coding` and `folder` (`Detect`, plugin `projects`) and the detector helpers (`codingType`, `folderType`) | `plugin-sdk` |
| `project-git` | the engine git, worktree and forge primitives (docs/PROJECTS.md): the one git runner (`Git`), the async runner and lane scheduler (`GitAsync`, `GitScheduler`), the git probe (`Probe`), the marker reader (`Marker`), the remote parser and forge recognition (`Remotes`), the dedupe keys (`Dedupe`), the worktree helpers, checkpoints and the forge adapters | `core`, `kernel` |
| `plugin-sdk` | the public plugin authoring API: the kernel authoring surface (`Service`, `definePlugin`, `Context`, capabilities, hooks, assignment options and entry types), core/agent/sessions/storage authoring contracts, the clock seam (`SystemClock`, `ManualClock`), provider-independent model client and catalogue helpers, harness authoring, data-access helpers and the Wave 6-9 host-binding contracts (`AgentHostBindings`, `McpHostBindings`, `ScriptToolsHostBindings`, `UiHostBindings`, `MarketplaceHostBindings`, `CouncilHostBindings`, `TaskBoardHostBindings`, `Wave8HostBindings`), plus `GitError`, `runGitAsync`, trace and session helpers | `agent`, `core`, `harnesses`, `kernel`, `project-git`, `protocol`, `script-runner`, `sessions`, `storage`, `ui-sdk` (types only, inlined in released declarations) |
| `plugin-clock` | clock seam plugins (`System`, `Manual`) | `plugin-sdk` |
| `plugin-code-graph` | read-only code navigation graph (`CodeGraph`: `bun:sqlite` WAL+FTS5 store, worktree-shared parses, RWR explore spines and impact analysis) | `plugin-sdk` |
| `plugin-issue-gate` | the issue-first delegation gate (`IssueGate`: a `pre_tool_use` hook that blocks a delegation whose issue is missing, unknown or closed) | `plugin-sdk` |
| `plugin-extractors` | file extractors behind `IFileExtractor` (text, docx, pptx, xlsx, PDF, legacy, zip; `defaultExtractors()`); a library of extractors, not a kernel plugin (docs/EXTRACTION.md) | `plugin-sdk` |
| `plugin-storage` | the storage seam plugin (uses only `openStorage`) | `plugin-sdk` |
| `plugin-trace` | provenance archive, session trace builder and renderer | `plugin-sdk` |
| `plugin-seams` | the session-side seams: `embedding`, `access`, `screen`, `localTranscriber`, `traceStore`, `tenant`, `files`, `extractors` (plugins and the `live*` getters) | `plugin-sdk` |
| `host` | **what a consumer imports**: `createHost` boots the kernel, builds the session env from the registries and seams, runs the background loops (`docs/HOST.md`) | `agent`, `core`, `event-bus`, `harnesses`, `kernel`, `notifications`, `openrouter`, `playwright-runner`, `plugin-agent`, `plugin-agents`, `plugin-auth`, `plugin-commands`, `plugin-council`, `plugin-data`, `plugin-extractors`, `plugin-harnesses`, `plugin-marketplace`, `plugin-mcp`, `plugin-models`, `plugin-prompts`, `plugin-providers`, `plugin-script-tools`, `plugin-sdk`, `plugin-seams`, `plugin-secrets`, `plugin-skills`, `plugin-storage`, `plugin-task-board`, `plugin-tools`, `plugin-trace`, `plugin-ui`, `project-git`, `protocol`, `script-runner`, `sessions`, `storage`, `ui-sdk`, `webhooks` |
| `plugin-agent` | `registryAgent`, `RegistryToolRuntime`, `compactedLoop`, provenance/prompt/skill registry helpers and host bindings | `plugin-sdk` |
| `plugin-auth` | the auth seam: token format and hashing, database/static/launch authenticators, lockout and audit events (`Auth`) | `plugin-sdk` |
| `plugin-browser-tools` | visible browser tools: the eight `browser_*` turn tools on the browser automation port (`Tools`) | `plugin-sdk` |
| `plugin-capability-sample` | the capability sample plugins `capability-sample` (gate hook, per-turn note tool, events and data) and `capability-sample-probe` (denied-capability proof) (`Sample`, `Probe`) | `plugin-sdk` |
| `plugin-code-review` | code review records, files and findings as plugin data, review/file/finding state machines and the `review` tool (`CodeReview`) | `plugin-sdk` |
| `plugin-computer-tools` | computer tools: the `computer_*` turn tools on the computer automation port (experimental; `Tools`) | `plugin-sdk` |
| `plugin-computer-use-dictation` | bridges dictation and computer-use sessions: spoken stop-word cancellation and utterance routing (`Bridge`) | `plugin-sdk` |
| `plugin-council` | background councils with model and agent members (`Council`, browser-safe `Ui`) | `plugin-sdk` |
| `plugin-dictation` | dictation service: utterance stream and spoken stop-word detection (`Dictation`) | `plugin-sdk` |
| `plugin-script-tools` | script tools: model-written script tools with manifests in user and project folders (`Tools`) | `plugin-sdk` |
| `plugin-secrets` | the secrets seam: reference parsing, environment/file and encrypted database providers, and redaction (`Db`) | `plugin-sdk` |
| `plugin-task-board` | task board core plugin: issue tools, delegation gating, review lifecycle, task skills and board UI (`TaskBoard`, `Pane`, browser-safe `Ui`) | `plugin-sdk` |
| `storage-mikro-sqlite` | SQLite driver (`@mikro-orm/sqlite`) | `storage` |
| `storage-mikro-postgres` | PostgreSQL driver (`@mikro-orm/postgresql`) | `storage` |

`storage-mikro-libsql`, `storage-mikro-sqlite` and `storage-mikro-postgres` keep unscoped names for now. `openStorage` loads the driver of the URL's database by package name; the default (libSQL, `storage-mikro-libsql`) is a dependency of the root and of consumers, not of `storage`.

### Dependency graph

```
protocol/Never  <-  core  <-  agent  <-  harnesses
            ^
            |---  sessions  <-  storage  <-  storage-mikro-libsql
                                         <-  storage-mikro-sqlite
                                         <-  storage-mikro-postgres
kernel                (imports only `protocol/Never` and, for the `ui` registry's validator, `protocol/wire`)
protocol              (no sibling dependencies; zod only, browser-safe: no node: module, no other package)
openrouter            (leaf like protocol: no sibling dependencies; zod only, browser-safe; `core` imports it)
event-bus             (leaf: no sibling dependencies, no third party; storage and notifications import it)
notifications         (imports agent, event-bus and the storage port types; used by host and API)

plugin-* (all 33 migrated plugin packages)  ->  plugin-sdk
plugin-sdk -> agent, core, harnesses, kernel, project-git, protocol, script-runner, sessions, storage
plugin-* and plugin-sdk  <-  host  (host composes the plugins and supplies their runtime bindings; see the host row)
```

All 33 migrated plugin packages declare `@agent-harness/plugin-sdk` (`^0.1.0`) and Cordis (`~4.1.0`) as peers and import only the SDK root and package-local files; the host supplies their runtime values through the SDK host bindings. Nothing in the library imports a plugin package.

## SDKs and tooling

The public SDKs and the plugin lint checker live in their own workspace roots and keep their package names:

| Package (`@agent-harness/...`) | Path | Holds |
| --- | --- | --- |
| `client-sdk` | `sdks/agent-harness-client-sdk` | the browser-safe client of the API ([CLIENT_SDK.md](CLIENT_SDK.md)) |
| `plugin-sdk` | `sdks/agent-harness-plugin-sdk` | the plugin authoring API ([README](../sdks/agent-harness-plugin-sdk/README.md)) |
| `ui-sdk` | `sdks/agent-harness-ui-sdk` | the browser UI contribution SDK ([UI_PLUGINS.md](UI_PLUGINS.md)) |
| `plugin-lint` | `tooling/plugin-lint` | the plugin boundary checker ([README](../tooling/plugin-lint/README.md)) |

The three SDKs release together with one coordinated version (`0.1.0`, the root version): `bun run build:sdks [--out <dir>]`
writes `<dir>/sdks/{client-sdk,plugin-sdk,ui-sdk}` and `<dir>/manifests/compatibility.json` with each SDK's explicit
exports, dependencies, peers, host protocol and UI-contract compatibility and per-file SHA-256 plus aggregate integrity
(docs/RELEASING.md, "SDK releases"). The legacy `bun run build:plugin-sdk` still writes `dist/plugin-sdk`. Consuming the
source workspace folders below is unchanged by a release.

Edges between engine libraries (an arrow reads "imports") - `agent -> core, protocol`; `harnesses -> acp, agent, core`; `sessions -> core, agent, project-git`; `storage -> agent, core, event-bus, sessions`; `kernel -> core, protocol`; `storage-mikro-* -> storage` - are declared as `workspace:*` in each package's `package.json`; plugin packages declare their SDK/Cordis peers instead. The graph is acyclic.

## Apps

Deployables live under `apps/`, one folder each, in the same Bun workspace (`workspaces: ["packages/*", "apps/*", "sdks/*", "plugins/*", "tooling/*"]`; `tsconfig.base.json` maps their names like a package's). An app is a **consumer** of the library: it imports a package, or another app, only through a public entry (a package's `exports` map without the `repo` condition), strictly from day one: the guard that counts deep imports between packages has no exceptions for `apps/` (`tests/guards/PublicSurface.test.ts`), and the literal and duplication guards scan every workspace's `src` too. A package never imports an app.

| App (`@agent-harness/...`) | Holds | Imports |
| --- | --- | --- |
| `app` (`apps/agent-harness-app`) | the desktop app: a Tauri v2 shell (`src-tauri`, not compiled yet) around a React UI written on the client SDK only, with a demo mode on the SDK's fake (docs/APP.md) | `client-sdk` (root and `testing` entries), `api` and `harnesses` for desktop builds |
| `api` (`apps/agent-harness-api`) | the API server: the REST routes and the WebSocket generated from the protocol catalogue, auth at the door, `createDispatcher(host)`, the `agent-harness-api` program (docs/API_SERVER.md) | `protocol`, `host`, `core`, `event-bus`, `notifications`, `sessions` (`services`) |
| `cli` (`apps/agent-harness-cli`) | the command line: the `agent-harness` and `agha` program over the client SDK, `serve` and `--local` through the API app (docs/CLI.md) | `client-sdk`, `protocol`; `api`, `host`, `core` (only `serve` and `--local`) |

### Why `agent` also holds `tools` and `skills`

`agent` and `tools` import each other (the loop runs tools; a few tool files use agent types), so they could not be separate
packages without a cycle. `skills` is small and used only by those two. They share a package; the folders (`src/tools`,
`src/skills`) keep the old boundaries visible. `operations` (which only imports core) and `Identity` live in `core`.

### Layer rules

1. A package imports only the packages to its left in the graph above, and never itself by package name. **One exception, for plugin
   packages (`plugins/*`) only:** a module of the package may import a *helper* module of the same package by its package name
   (`@agent-harness/plugin-harnesses/Errors` from `Router.ts`; `@agent-harness/plugin-tools/Runtime` from `Builtin.ts`).
   - *Why.* The reloader bundles a plugin entry privately and leaves `@agent-harness/*` external. A class that several entries
     share (so `instanceof` holds, and its module state is one) must therefore be loaded from outside every bundle: a relative import
     would give each entry its own copy.
   - *What is a helper.* Any module that is not an entry. An **entry** is a module a row of `config/plugins.yaml` names, or one the
     kernel would mount: it has a `default` export or an `apply` export (`pluginOf`, `kernel/src/reload/Reloader.ts`). An entry is never
     imported by package name (that would pull a second copy of a plugin into another bundle), and neither is the package root
     `index`, a barrel of entries.
   - *Consequence.* The helper is host code: shared, loaded once, and **not reloaded by a swap**; changing it needs a restart
     (docs/PLUGINS.md).
   - *Enforced* by the guard scenario "a package never imports itself by name" (`tests/bdd/GuardSteps.ts`,
     `features/fake/invariants.feature`): a non-plugin package that imports itself, or a plugin package that imports an entry or its root
     by its own name, fails it.
2. Inside a package, imports are relative. Across packages they are package imports: `@agent-harness/core/Ids`,
   never `../../core/Ids` or `../../packages/...`.
3. `core` imports one sibling, `protocol/Never` (the `assertNever` helper, a single dependency-free file; re-exported from the `core` entry), and carries no database, storage or CLI dependency (only zod, the Bedrock SDK and OpenTelemetry API) (`bun run typecheck:core` type-checks `packages/core` alone against
   its own `package.json`).
4. `sessions` talks to storage only through its ports; `storage` implements them. Drivers (`storage-mikro-*`) are leaves and
   are loaded lazily by `openStorage`.
5. A package declares every third-party library it imports in its own `package.json`. The root keeps only dev tooling, the
   workspace links and what `tests/` and `examples/` import themselves.
6. No cycle between packages. When two would need each other (as `agent` and `tools` did), they share a package.

## What a consumer imports: the host

A program that builds on the packages imports `@agent-harness/host` (`createHost`, [docs/HOST.md](HOST.md)) and the session operations
it calls (`@agent-harness/sessions/services`). It does not import `createSessionEnv`, `registryAgent`, `StaticAgentSource`, the
unit of work or a plugin's classes to wire them together: the host boots the kernel from a plugins file, derives the session env from
the registries and seams, seeds the session types and owns the loops. `createSessionEnv` is the unit-path factory (no kernel: a file
or memory unit, a manual clock), kept for the unit tests; a guard (`invariants.feature`) lists the files that may call it.
`config/plugins.consumer.yaml` is a plugins file whose modules are package specifiers, usable from any project that depends on the packages.

## The exports convention

Every package has an entry (`"."`, `src/index.ts`), the exact paths a plugins file or a bundle names, and a `repo` condition for the rest:

```json
"exports": { ".": "./src/index.ts", "./System": "./src/System.ts", "./*": { "repo": "./src/*.ts" } }
```

Inside this repository (tsc through `customConditions`, Bun through `paths` in `tsconfig.base.json`) `@agent-harness/core/Ids` is
`packages/core/src/Ids.ts`, and a folder's index is addressed explicitly (`@agent-harness/agent/tools/index`). A consumer has no `repo` condition: it
imports the entries, and the rest is not importable. The entries, how to add one and how a consumer pinned to a commit reads the changes:
[PUBLIC_API.md](PUBLIC_API.md).

## Using the packages from another repository

There is no registry and no build for source consumers: the consumer runs on Bun and imports the TypeScript source through `exports`. (For an installable SDK folder with bundled JavaScript and declarations instead, see docs/RELEASING.md, "SDK releases".) Tested on
Windows with Bun 1.4.5, each way with a fresh consumer outside this repo that builds an agent on a scripted model, opens the default
libSQL storage (`openStorage`), runs a turn with a tool call, reads the session back, boots a kernel from a plugins YAML with a plugin of its own, and passes
`tsc` (`moduleResolution: bundler`) so the types resolve through `exports`.

### Recommended: the checkout as workspaces of the consumer

Every `workspace:*` dependency between the packages resolves, each package exists once (class identity holds), the consumer's
`node_modules/@agent-harness/*` are symlinks into the checkout (edit the library, the consumer sees it at once), and the checkout
itself still needs one `bun install` (its third party dependencies, the drivers included, live in the checkout's `node_modules`).

```
git clone <this repo> C:/src/agent-harness                  # once; update with git pull
bun C:/src/agent-harness/examples/consumer-init.ts C:/src/my-cli --name my-cli     # [--packages core,agent,sessions,storage,kernel,harnesses]
cd C:/src/my-cli && bun install && bun src/main.ts && bunx tsc -p .
```

`consumer-init.ts` writes the consumer's `package.json`, `bunfig.toml`, `tsconfig.json` and `src/main.ts` (a copy of `examples/minimal-cli.ts`).

**The consumer must install with the hoisted linker** (`[install] linker = "hoisted"` in its `bunfig.toml`, which the script writes). Bun's
default for a project with workspaces is the isolated linker, and with workspaces that live in another checkout it writes the consumer's
links into the checkout's own workspace package folders under `packages/*`, `apps/*`, `sdks/*`, `plugins/*` or `tooling/*` (found by
running it: the checkout's Postgres tests then loaded modules from the consumer's folder). Hoisted leaves the checkout untouched. If a
checkout was hit, `rm -rf packages/*/node_modules apps/*/node_modules sdks/*/node_modules plugins/*/node_modules tooling/*/node_modules && bun install` there.

The manifest it writes is just (plus the zod and dev tooling entries):

```json
{
  "workspaces": ["C:/src/agent-harness/packages/core", "C:/src/agent-harness/packages/agent"],
  "dependencies": { "@agent-harness/agent": "workspace:*", "zod": "^4.6.7" }
}
```

List in `workspaces` the packages you use **and every sibling they depend on** (the script computes this closure; a missing one fails
the install with `workspace:* failed to resolve`). A glob per workspace root (`".../packages/*"`, `".../sdks/*"`, `".../tooling/*"`, `".../apps/*"`), absolute or relative to the
consumer, also works and installs every package's dependencies, drivers included. Add `@agent-harness/storage-mikro-sqlite` or `-postgres` to `--packages` to
use those drivers (libSQL is the separate `storage-mikro-libsql` package, the default driver: list it too). The paths are machine specific, so the consumer's manifest is not portable between
machines; regenerate it.

### The other ways, and what was found

| Way | Result on Windows / Bun 1.4.5 |
|---|---|
| `link:` paths in the consumer: `"@agent-harness/agent": "link:C:/src/agent-harness/packages/agent"` for each package used | Works (runtime and types). No global state. The checkout must have had `bun install` (the linked packages find their own third party dependencies in the checkout's `node_modules`), and the consumer lists every sibling it links. |
| `bun link`: `cd packages/<p> && bun link` per package, then `bun link @agent-harness/<p>` in the consumer (`--save` writes `link:` entries) | Works, same prerequisite as above. Registers the packages in Bun's global store (`bun unlink` undoes it); links survived a later `bun install` in the test. |
| `file:` paths | Fails as is: `workspace:*` inside the copied packages does not resolve (`Workspace dependency "@agent-harness/sessions" not found`). With `"overrides"` mapping each `@agent-harness/*` to its `file:` path it installs, but Bun's default hoisted layout then copies `core` twice (nested under `agent`) and a turn fails with a zod error (two instances of one enum). Works only with `bun install --linker isolated`, and it copies the sources: a change in the checkout needs a reinstall. Not recommended. |
| Git dependency (`git+file:///path/repo#main` or a URL) | Does not work. It installs the repository root (package `agent-harness`, whose own `workspace:*` dependencies cannot resolve), Bun has no sub-directory selector (`#main&path:packages/core` is read as a ref and fails), and overrides cannot point into the clone. Use it only when a repository publishes one package, which this one does not. |
| Workspace (above) | Works; the recommended way. |

Notes for every way: the consumer runs under Bun (no build), and the packages' `exports` give the entries only (docs/PUBLIC_API.md), so imports are
`@agent-harness/agent`, `@agent-harness/core`, `@agent-harness/sessions/services`. A relative storage URL needs a folder
in the path: use `libsql:./data/app.db`, not `libsql:./app.db`.

### Installing a released SDK folder

`bun run build:sdks --out <dir>` produces installable folders for the client, plugin and UI SDKs (docs/RELEASING.md, "SDK
releases"): they carry bundled JavaScript, complete declarations and explicit `exports`, and declare only published
dependency and peer ranges (no `workspace:` ranges, no `@agent-harness/*` dependencies, no source wildcard). Installing one
into a consumer needs that folder, its declared dependencies and peers, and Bun; it does not need this checkout's workspace
graph or network access when those packages are already available locally. Verify the folder against
`<dir>/manifests/compatibility.json` (host contract, peers, per-file SHA-256 and aggregate integrity) and follow the upgrade
steps in docs/RELEASING.md. A clean external consumer run with the released SDKs is still an open gate (Waves 4–7).

## Working in the repository

- `bun install` at the root links the workspace (`node_modules/@agent-harness/*`) and installs each package's own
  dependencies; no `--linker hoisted` is needed.
- `bun run typecheck` checks the root project first, then runs the `typecheck` script of every workspace across the five roots,
  one at a time (`scripts/TypecheckWorkspaces.ts`). Every tsconfig extends `tsconfig.base.json`.
- `bun test` runs the suites in `tests/` (`bunfig.toml` sets `root = "tests"`).
- A plugin row names a plugin by file (`./plugins/tools/src/Builtin.ts`) or by package specifier
  (`@agent-harness/plugin-tools/Builtin`); both are bundled and hot reloaded (`docs/PLUGINS.md`).
- Hot-reloaded plugins `require` the host's own instance of every `@agent-harness/*` package (the kernel's default
  `external`, which covers the `plugin-*` packages), so class identity holds across the plugin boundary, between plugins included.

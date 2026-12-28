# Packages

The library is a Bun workspace of packages under `packages/`. There is no build step and no registry: each `package.json`
`exports` points straight at TypeScript source, and consumers run on Bun. `tests/` (the BDD and unit suites),
`examples/` and `config/` stay at the repository root and import the packages by name.

## The packages

| Package (`@agent-harness/...`) | Holds | Depends on (siblings) |
| --- | --- | --- |
| `core` | ids, messages, the model client and its bindings (Bedrock, ...), the model catalogue and its two files (`models/File.ts`), pricing (`models/Pricing.ts`), tracing, `operations/` (classify, summarize, ...), `Identity.ts` (`HARNESS_NAME`, the one place the project name is spelled) | `protocol` (only the `Never` entry: `assertNever`, `ignoreUnknown`), `openrouter` (the chat wire shapes the provider converters in `converters/` target) |
| `agent` | the agent and its turn engine (`Agent`, `Run`, `Turn`, `engine/`, `default/`, `events/`, `records/`, `harness/`), the tool layer (`tools/`: contracts, router, MCP, sandbox) and `skills/` | `core` |
| `harnesses` | the Claude Code, Pi and Codex CLI bindings and the local model gateway (Anthropic, OpenAI Chat and OpenAI Responses codecs; `docs/MODEL_GATEWAY.md`). **Experimental:** the gateway and the Pi and Codex bindings ([EXPERIMENTAL.md](EXPERIMENTAL.md)) | `core`, `agent` |
| `sessions` | session services, records, the ports (repositories, `ISessionUnitOfWork`) and the session graphs; storage-agnostic | `core`, `agent`, `project-git` |
| `storage` | storage contracts (`IStorage`, `openStorage`, capabilities, `Json`) and the MikroORM entities, repositories and dialect helpers every driver reuses (`orm/mikro`); no database driver | `core`, `agent`, `sessions` |
| `kernel` | the plugin kernel (Cordis based registry, loader, hot reload) | `protocol` (only the `Never` entry: `assertNever`) |
| `protocol` | the transport-neutral, browser-safe contract of the API: the 106 methods as zod schemas, wire types, the error table, the WebSocket messages and feed events, the case mapping and the OpenAPI and JSON Schema generators (docs/PROTOCOL.md), and `Never` (`assertNever`, `ignoreUnknown`: the one home of the exhaustive-`switch` helper, tiny and browser-safe, so `core` re-exports it and the client SDK, hence the app, reaches it); a library, no server | none (third party only: zod) |
| `storage-mikro-libsql` | libSQL driver (`@mikro-orm/libsql`), the default store | `storage` |
| `openrouter` | the OpenRouter API shapes as zod schemas, generated from a vendored, pruned copy of OpenRouter's OpenAPI spec (docs/OPENROUTER_API.md); a library, browser-safe; `core` imports it (`converters/`) | none (third party only: zod; `@hey-api/openapi-ts` is a dev dependency) |
| `event-bus` | the event envelope and `EventType` table, `matchTopic`, the `Bus` interface, `MemoryBus` and the durable consumer runner (docs/EVENT_BUS.md); a library, no storage yet | none (no dependency) |
| `notifications` | the notification service (docs/specs/EVENT_BUS_PLAN.md, 3.6): rules table, channels (the inbox and the hook-up point for extra ones), per kind and channel preferences, de-duplication and coalescing, the in-memory presence registry and the one-client OS rule; a durable consumer of the bus; a library, the host mounts it | `agent` (kinds and titles), `event-bus`, `storage` (the `INotificationRepository` port, types only) |
| `webhooks` | outbound webhooks (docs/WEBHOOKS.md): Standard Webhooks signing, the SSRF URL guard, one delivery, the retry schedule and `WebhookService` (a durable bus consumer per subscription); a library, the host mounts it | `core`, `event-bus`, `storage` (types) |
| `plugin-models` | model catalogue plugins (`Catalogue`, `Inline`: the two model files into the `models` registry) and the catalogue entry helpers | `core`, `kernel` |
| `plugin-providers` | model providers (`Bedrock`, `Ollama`: one entry per provider row of their protocol; `Fake`; `Stress`, the stress-test mock) and `Resolve` (`registryClient`) | `agent` (`Stress` only: the limit setters), `core`, `kernel`, `plugin-models` |
| `plugin-harnesses` | harness plugins (own loop, `ClaudeCode`, `Pi`, `Codex`; `Pi` and `Codex` are experimental and not in the default plugins file) and the `Router` | `agent`, `harnesses`, `kernel` |
| `plugin-tools` | tool plugins (`Builtin`, `Local`, `Memory`, `Delegates`) and `Runtime` | `agent`, `sessions`, `kernel`, `plugin-providers`, `plugin-seams` (`Memory` only) |
| `plugin-skills` | skills from folders, authored skills and the bundled internal skills (`Directory`, `Authored`, `Internal`) | `plugin-sdk` |
| `plugin-agents` | the agents catalogue: the `agents-directory` plugin (`*.agent.yaml` of the shipped, user, project and bundle scopes into the `agents` registry) and the resolve, write and export helpers (`Resolve`, `Write`, `Export`; docs/AGENTS.md) | `plugin-sdk` |
| `plugin-mcp` | MCP servers (docs/MCP.md): declared in the plugins file, connected by a person, shipped by a bundle; their tools in the `tools` registry as `<server>___<tool>`, the `/mcp:*` commands | `agent`, `core`, `kernel`, `plugin-tools` |
| `plugin-data` | the `data` plugin: `ctx.data`, collections, files, vectors, consent (docs/PLUGIN_DATA.md) | `core`, `kernel`, `sessions` |
| `plugin-notes-data` | the example plugin `notes-data`: a `notes` collection (docs/PLUGIN_DATA.md, "Example: notes-data") | `kernel`, `plugin-data` |
| `plugin-marketplace` | plugin bundles (skills and commands in one folder, `Bundles`) and the marketplace that installs them (`Marketplace`: catalogues, install state, `/plugin:*` commands; docs/MARKETPLACE.md) | `agent`, `core`, `kernel`, `plugin-agents`, `plugin-mcp`, `plugin-prompts`, `plugin-skills`, `project-git` |
| `plugin-ui` | the `config/ui/` directory plugin: manifest files that put entries in the desktop app's slots (`ui` registry, docs/specs/UI_SLOTS.md) | `kernel`, `protocol` |
| `plugin-commands` | built-in command domains (`Client`, `Debug`, `Files`, `Memory`, `Models`, `Sessions`, `Turns`), argument parsing (`Arguments`) and the pure command resolver (`Resolve`; docs/COMMANDS.md) | `plugin-sdk` |
| `plugin-prompts` | operation and user prompt directories, prompt tools and shipped user prompt examples (`Directory`, `Tools`, `UserDirectory`, `UserExamples`) | `plugin-sdk` |
| `plugin-projects` | the built-in project types `coding` and `folder` (`Detect`, plugin `projects`) and the detector helpers (`codingType`, `folderType`) | `plugin-sdk` |
| `project-git` | the engine git, worktree and forge primitives (docs/PROJECTS.md): the one git runner (`Git`), the async runner and lane scheduler (`GitAsync`, `GitScheduler`), the git probe (`Probe`), the marker reader (`Marker`), the remote parser and forge recognition (`Remotes`), the dedupe keys (`Dedupe`), the worktree helpers, checkpoints and the forge adapters | `core`, `kernel` |
| `plugin-sdk` | the public plugin authoring API: the kernel authoring surface (`Service`, `definePlugin`, `Context`, capabilities, hooks, assignment options and entry types), the core and agent authoring entries (agents, commands, prompts, skills and project types), the leaf helpers (`assertNever`, `yamlText`, `ISSUE_WRITE`, `IssueState`, `holdsSecrets`, `SEARCH_SKIPPED`, `HookDecisionKind`) and the clock seam (`SystemClock`, `ManualClock`) | `agent`, `core`, `kernel`, `protocol`, `project-git` |
| `plugin-clock` | clock seam plugins (`System`, `Manual`) | `plugin-sdk` |
| `plugin-code-graph` | read-only code navigation graph (`CodeGraph`: `bun:sqlite` WAL+FTS5 store, worktree-shared parses, RWR explore spines and impact analysis) | `plugin-sdk` |
| `plugin-issue-gate` | the issue-first delegation gate (`IssueGate`: a `pre_tool_use` hook that blocks a delegation whose issue is missing, unknown or closed) | `plugin-sdk` |
| `plugin-extractors` | file extractors behind `IFileExtractor` (text, docx, pptx, xlsx, PDF; `defaultExtractors()`); a library of extractors, not a kernel plugin (docs/EXTRACTION.md) | `sessions` |
| `plugin-storage` | the storage seam plugin (uses only `openStorage`) | `kernel`, `storage`, `sessions` |
| `plugin-trace` | provenance archive, session trace builder and renderer | `core`, `agent`, `sessions`, `kernel` |
| `plugin-seams` | the session-side seams: `embedding`, `access`, `screen`, `traceStore`, `tenant` (plugins and the `live*` getters) | `core`, `kernel`, `sessions` |
| `host` | **what a consumer imports**: `createHost` boots the kernel, builds the session env from the registries and seams, runs the background loops (`docs/HOST.md`) | `agent`, `core`, `event-bus`, `harnesses`, `kernel`, `notifications`, `openrouter`, `playwright-runner`, `plugin-agent`, `plugin-agents`, `plugin-auth`, `plugin-commands`, `plugin-council`, `plugin-data`, `plugin-harnesses`, `plugin-marketplace`, `plugin-mcp`, `plugin-models`, `plugin-prompts`, `plugin-providers`, `plugin-seams`, `plugin-secrets`, `plugin-skills`, `plugin-storage`, `plugin-tools`, `plugin-trace`, `plugin-ui`, `project-git`, `protocol`, `sessions`, `storage`, `webhooks` |
| `plugin-agent` | `registryAgent`, an agent built from the registries alone | `core`, `agent`, `kernel`, `plugin-providers`, `plugin-skills`, `plugin-tools`, `plugin-harnesses` |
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
notifications         (imports agent, event-bus and the storage port types; nothing imports it yet)

plugin-models  <-  plugin-providers  <-  plugin-agent
plugin-tools, plugin-skills, plugin-harnesses  <-  plugin-agent
plugin-commands, plugin-prompts, plugin-agents, plugin-projects, plugin-skills -> plugin-sdk
plugin-clock, plugin-code-graph, plugin-issue-gate -> plugin-sdk
plugin-sdk -> agent, core, kernel, protocol, project-git
plugin-trace, plugin-storage      (leaves; each also imports kernel)
plugin-extractors  <-  sessions                  (leaf; imports the `sessions/files/Extractor` entry, no kernel)
plugin-seams  <-  plugin-tools  <-  plugin-agent  <-  host   (host also imports plugin-storage, plugin-harnesses, sessions, storage)
```

Plugin packages import `plugin-sdk` (the eight migrated plugins) or `kernel` plus the library packages shown in the table. Nothing in the library imports a plugin package.

Edges that exist in code (an arrow reads "imports"): `agent -> core`; `harnesses -> core, agent`; `sessions -> core, agent`;
`storage -> core, agent, sessions`; `storage-mikro-* -> storage`. Each is declared as `workspace:*` in the package's own
`package.json`. The graph is acyclic.

## Apps

Deployables live under `apps/`, one folder each, in the same Bun workspace (`workspaces: ["packages/*", "apps/*"]`; `tsconfig.base.json` maps their names like a package's). An app is a **consumer** of the library: it imports a package, or another app, only through a public entry (a package's `exports` map without the `repo` condition), strictly from day one: the guard that counts deep imports between packages has no exceptions for `apps/` (`tests/guards/PublicSurface.test.ts`), and the literal and duplication guards scan `apps/*/src` too. A package never imports an app.

| App (`@agent-harness/...`) | Holds | Imports |
| --- | --- | --- |
| `app` (`apps/agent-harness-app`) | the desktop app: a Tauri v2 shell (`src-tauri`, not compiled yet) around a React UI written on the client SDK only, with a demo mode on the SDK's fake (docs/APP.md) | `client-sdk` (root and `testing` entries) |
| `api` (`apps/agent-harness-api`) | the API server: the REST routes and the WebSocket generated from the protocol catalogue, auth at the door, `createDispatcher(host)`, the `agent-harness-api` program (docs/API_SERVER.md) | `protocol`, `host`, `core`, `sessions` (`services`) |
| `cli` (`apps/agent-harness-cli`) | the command line: the `agent-harness` and `agha` program over the client SDK, `serve` and `--local` through the API app (docs/CLI.md) | `client-sdk`, `protocol`; `api`, `host`, `core` (only `serve` and `--local`) |

### Why `agent` also holds `tools` and `skills`

`agent` and `tools` import each other (the loop runs tools; a few tool files use agent types), so they could not be separate
packages without a cycle. `skills` is small and used only by those two. They share a package; the folders (`src/tools`,
`src/skills`) keep the old boundaries visible. `operations` (which only imports core) and `Identity` live in `core`.

### Layer rules

1. A package imports only the packages to its left in the graph above, and never itself by package name. **One exception, for plugin
   packages (`packages/plugin-*`) only:** a module of the package may import a *helper* module of the same package by its package name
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

There is no registry and no build: the consumer runs on Bun and imports the TypeScript source through `exports`. Tested on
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
links into the checkout's own `packages/*/node_modules` (found by running it: the checkout's Postgres tests then loaded modules from the
consumer's folder). Hoisted leaves the checkout untouched. If a checkout was hit, `rm -rf packages/*/node_modules && bun install` there.

The manifest it writes is just (plus the zod and dev tooling entries):

```json
{
  "workspaces": ["C:/src/agent-harness/packages/core", "C:/src/agent-harness/packages/agent"],
  "dependencies": { "@agent-harness/agent": "workspace:*", "zod": "^4.6.7" }
}
```

List in `workspaces` the packages you use **and every sibling they depend on** (the script computes this closure; a missing one fails
the install with `workspace:* failed to resolve`). A glob `".../packages/*"`, absolute or relative to the consumer, also works and
installs every package's dependencies, drivers included. Add `@agent-harness/storage-mikro-sqlite` or `-postgres` to `--packages` to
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

## Working in the repository

- `bun install` at the root links the workspace (`node_modules/@agent-harness/*`) and installs each package's own
  dependencies; no `--linker hoisted` is needed.
- `bun run typecheck` checks the root project (`tests`, `plugins`, `examples`) and then each package (`tsc --noEmit` in each).
  Every tsconfig extends `tsconfig.base.json`.
- `bun test` runs the suites in `tests/` (`bunfig.toml` sets `root = "tests"`).
- A plugin row names a plugin by file (`./packages/plugin-tools/src/Builtin.ts`) or by package specifier
  (`@agent-harness/plugin-tools/Builtin`); both are bundled and hot reloaded (`docs/PLUGINS.md`).
- Hot-reloaded plugins `require` the host's own instance of every `@agent-harness/*` package (the kernel's default
  `external`, which covers the `plugin-*` packages), so class identity holds across the plugin boundary, between plugins included.

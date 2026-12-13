# 09 Package boundaries and the public surface

Repo agent-harness at main d59f063 (read-only). Scratch scripts and raw JSON live beside this file:
`scan.cjs` (import scan), `an.cjs`/`cls.cjs`/`deep.cjs`/`ex.cjs` (graph, classes, deep imports, examples/docs), `names.cjs` (exported names),
`rl/` (reload/exports experiments). Numbers below are reproducible with `node scan.cjs && node an.cjs && node cls.cjs`.

## 0. Method and caveats

- TypeScript 7 in this repo (native `tsc`) ships no JS compiler API, so the scan is a statement-anchored regex over **git-tracked** files
  (`git ls-files`; block comments blanked): `import|export ... from "x"`, `import "x"`, `import("x")`. `.md/.yaml/.feature` are matched for the
  text `@agent-harness/...` (docs, config). Names imported are the named bindings (`import * as` not counted).
- Hygiene finding that skews any untracked-file scan: `tests/bdd/plugins/EndToEnd/.work-*` holds 1462 leftover sandbox dirs (gitignored, GuardSteps
  skips them). A scan of the working tree gives 438 fake "test importers" of `kernel`; tracked-only gives 10. Clean them.
- Classes (definition used throughout, per module = one `src/**.ts` file, 413 total):
  - PUBLIC: named by examples/, docs/ or config/ (what a consumer is shown). Docs hits include prose mentions, so this is an upper bound.
  - SEMI: not shown to consumers, imported by another package of the library.
  - INTERNAL: imported only inside its own package (178), or additionally only by tests (84, "tests-only").
- "tests/" are the library's own suites: they legitimately need internals. They are reported separately and are NOT counted as consumers.
- The scan never reports relative cross-package imports (`../../core`): 0 found, layer rule 2 holds.

## 1. Per-package exports maps (today)

| Package | `exports` | src files |
|---|---|---|
| core | `./*` only (no root, no index) | 65 |
| agent, harnesses, sessions, storage, kernel | `.` -> index.ts, `./*` -> `src/*.ts` | 113, 14, 121, 35, 17 |
| plugin-agent, plugin-models, plugin-trace | `./*` only (no root) | 2, 3, 3 |
| plugin-clock/-harnesses/-prompts/-providers/-skills/-storage/-tools | `.` + `./*` | 3, 9, 4, 6, 2, 2, 6 |
| storage-mikro-libsql/-sqlite/-postgres | `.` + `./*` | 3, 2, 3 |

`./*` -> `./src/*.ts` also matches nested paths (`core/bindings/bedrock/Models`), so all 413 modules are importable. The `.` roots exist for
15 packages but are hardly used: only the `kernel` root (25 library importers) and `harnesses` root (plugin-harnesses) are real; `agent`'s
211-line root has one example hit; `sessions` and `storage` roots have none outside docs.

## 2. Import volume

Cross-package import statements (package name specifiers, tracked files):

| From | root | flat (`pkg/X`) | deep (`pkg/a/X`) | total |
|---|---|---|---|---|
| packages/ (library) | 37 | 378 | 404 | 819 |
| tests/ | 23 | 321 | 476 | 820 |
| examples/ | 5 | 43 | 48 | 96 |

- **Deep imports: 404 in the library, 476 in tests, 48 in examples (928 statements, 163 distinct deep modules).** This is the migration size.
- 138 of 413 modules are imported across a package boundary by the library; those 525 distinct names are the *real* API the library
  uses between its own packages. Names declared per package vs names used by other packages / by examples:

| Package | declared exports | names used by other packages | names used by examples |
|---|---|---|---|
| core | 608 | 195 | 30 |
| agent | 930 | 163 | 7 |
| sessions | 863 | 129 | 26 |
| storage | 130 | 12 | 2 |
| kernel | 71 | 15 | 2 |
| harnesses | 72 | 4 | 1 |
| plugin-* (all) | 82 | 7 | 2 |

  A stable surface is therefore roughly a quarter of what is exported today for core/sessions, under a fifth for agent.

## 3. Module classification (413 modules)

| Package | PUBLIC | SEMI | INTERNAL (own pkg) | INTERNAL tests-only |
|---|---|---|---|---|
| core | 16 | 23 | 12 | 14 |
| agent | 9 | 49 | 37 | 18 |
| sessions | 11 | 28 | 51 | 31 |
| storage | 1 | 2 | 28 | 4 |
| harnesses | 1 | 1 | 10 | 2 |
| kernel | 1 | 0 | 15 | 1 |
| plugin-* (10 packages) | 6 | 3 | 24 | 14 |
| storage-mikro-* (3) | 1 | 0 | 6 | 1 |
| **Total** | **45** | **106** | **178** | **84** |

(plugin-* PUBLIC: `plugin-harnesses/Errors`, `plugin-models/Entry`, `plugin-prompts` root, `plugin-tools/Builtin`, `plugin-tools/Runtime`, plus
one; these are mostly docs mentions of the self-import helper convention, not consumer API.)

PUBLIC modules with importer evidence (A=examples/docs/config hits, B=library packages, T=test files):

- core: `Messages` (A8 B70 T55), `Caller` (B62), `Clock` (B12), `Execution`, `Ids`, `Tokens`, `Identity`, `Chunking`, `EmbeddingInputs`,
  `generation/index` (B33), `generation/Result`, `generation/Settings`, `models/Capabilities`, `operations/index`, `bindings/Defaults`
  (8 example hits: `defaultClient`), `bindings/bedrock/Models`.
- agent: `Agent`, `Response`, `Delegates`, `tools/Contract`, `tools/Local`, `tools/Builtin`, `tools/index`, `harness/index`, `index`.
- sessions: `Agents`, `MemoryQuery`, `records/index` (B25), `repositories/UnitOfWork`, `services/Support` (the `createSessionEnv`), and six
  `services/Session*` used by `examples/Live*.ts` (SessionEmbedding, SessionGeneration, SessionHistorySearch, SessionMemory, SessionTurns).
- storage: `Storage` (`openStorage`, `IStorage`). kernel: root. harnesses: root.

Reading: the consumer-facing sessions surface is today *service modules by file name* (`services/SessionTurns`), which is the least stable
kind of name. `core` is the real shared vocabulary; `agent` and `sessions` expose their engines through the same door as their API.

## 4. Cross-package deep imports that look like layering leaks

Package graph from actual imports (non-text): `agent->core; harnesses->core,agent; sessions->core,agent; storage->core,agent,sessions;
storage-mikro-*->storage; plugin-*->kernel + the library packages in docs/PACKAGES.md`. It matches each package.json's `workspace:*` declarations
exactly (no undeclared, no unused). **Package-level cycles: 0** (Tarjan over 19 nodes). Exactly one runtime-only back edge exists and is
invisible to import scans: `storage` loads `storage-mikro-*` by name via `import(packageName)` (`Storage.ts:153`), while each driver imports
`@agent-harness/storage/...`. It is a lazy plugin-style edge, legitimate, but it means `storage`'s exports map must keep `Storage`, `orm/mikro/*`.

Leak candidates, by "who reaches into whose internals" (library only; module counts are distinct modules):

| Reaching package -> target folder | modules | Verdict |
|---|---|---|
| `sessions` -> `agent/default`, `agent/engine` (graphs/Chat, Compaction, Kinds, SessionRecovery, SessionTakeover) | 5 + 3 | LEAK: sessions assembles agent graphs from engine primitives (`engine/Graph`, `Route`, `Transition`, `default/nodes/*`, `default/Rules`). Needs a named "graph authoring" entry in agent. |
| `plugin-agent/Host.ts` -> `agent/engine/Graph`, `default/graphs/index`, `default/nodes/index`, `agent/prompts/Source`, `agent/events/*` | 6 | LEAK of same kind |
| `sessions` -> `agent/records/*` (8), `agent/events` (2), `agent/harness/*` (2), `agent/prompts` (1) | 13 | wire records: promote to `agent/records` entry |
| `harnesses`, `plugin-harnesses` -> `agent/harness/*` (Port, Services, Registry, Internal, cli/*) | 7 + 4 | SPI of the harness port: promote to `agent/harness` entry (it is already `agent/harness/index`) |
| `storage` -> `sessions/repositories/*` (19 modules, one per port) | 19 | legitimate SPI (storage implements the ports) but each port is a separate path; an `repositories/index` barrel already exists and is used by 1 test only |
| `storage-mikro-*` -> `storage/orm/mikro/{Begin,Storage,Columns..}` | 5 | driver SPI: should be an explicit `@agent-harness/storage/driver` entry |
| `plugin-providers`, `plugin-models`, `harnesses` -> `core/bindings/*`, `core/models/*`, `core/generation/*` | 8 | provider SPI: `core/bindings` index (3 lib importers of `bindings/index`) |
| `sessions`, `agent`, `plugin-agent` -> `core/ask/*` (4) | 4 | `core/ask` is a cross-package vocabulary (approvals) used from 3 packages; fine as a public entry |
| `plugin-trace` -> `sessions/services/{Support,SessionTrace}`, `agent/records/*` | 4 | plugin reaching service internals: wants a `sessions` public `trace` entry |
| `plugin-tools`, `plugin-storage` -> `sessions/repositories/UnitOfWork`, `MemoryQuery` | 3 | already PUBLIC; ok |

Most extreme single deep imports: `core/generation/index` (33 library importers), `sessions/records/index` (25), `core/generation/Result` (15),
`core/ask/index` (14), `agent/records/AgentConfig` (12), `core/models/Catalogue` (9). They are really public vocabulary that happens to sit in
sub-folders; the work is naming entries, not removing imports.

Self-imports by package name (layer-rule-1 exception): 6, all in plugin-* (`plugin-harnesses/Errors` from Cli, Router; `plugin-tools/Runtime` from
Builtin, Delegates, Local, Memory). Matches the doc and the guard.

## 5. What a consumer is shown (examples/, docs/) vs reality

`examples/minimal-cli.ts` ("the smallest CLI"): 11 imports from 2 packages, **9 distinct modules**, 7 of them deep or flat internals:
`agent/Agent`, `agent/Response`, `agent/tools/Contract`, `agent/tools/Local`, `core/Execution`, `core/generation/index`, `core/generation/Settings`,
`core/Messages`, `core/models/Capabilities`. To run an agent against a scripted model the consumer must implement `IAiGenerator` by hand, which
forces `AiGenerationSchema`, `AiUsageSchema`, `AiStopReason`, `AiResolvedTextSettingsSchema`, `textInTextOut`, `AiRole`. There is no
`@agent-harness/agent` root import anywhere in examples, although the root exists and docs recommend it. A fake/scripted model helper
(there is `plugin-providers/Fake`) is not offered to consumers, so the minimal example teaches wire-level internals.

`examples/consumer-init.ts`: writes a manifest whose workspaces are the checkout's package folders plus the `workspace:*` closure; default
packages `core,agent,sessions,storage,kernel,harnesses`; copies `minimal-cli.ts` to `src/main.ts`. It is consistent with PACKAGES.md ("recommended:
workspace"). It makes the consumer depend on the *whole* package folder, so an `exports` restriction takes effect immediately for consumers (good).
It does NOT tell the consumer which sub-paths are stable; the only hint is "imports are `@agent-harness/agent/Agent`".

`docs/PACKAGES.md`: states "every file is importable by name" as the convention ("a folder's index is addressed explicitly:
`agent/tools/index`, `core/operations/index`"), and says the root is `src/index.ts` for "the package root `@agent-harness/agent`" but `core` has none.
Mismatches with reality:
1. It documents deep-path imports as the supported way; no concept of public vs internal. After this change that paragraph must be rewritten.
2. Says `plugin-*` roots are barrels of entries and must not be imported by name; `plugin-prompts` root IS imported by an example, and 4 other
   plugin packages' roots re-export default entries (`plugin-clock`: `manualClock`, `systemClock`).
3. "Edges that exist in code" lists only 6 packages; the table does state all, and the scan confirms the table (no drift in the graph).
4. `storage-mikro-*` keep unscoped names while everything else is `@agent-harness/*`: a consumer sees two naming schemes.
5. `config/plugins.yaml` rows are file paths (`./packages/plugin-clock/src/System.ts`), which only work inside this repo; a consumer must use the
   package specifier form (`@agent-harness/plugin-clock/System`), documented in one sentence only.

docs/ hits (15 distinct specifiers): `agent`, `agent/Agent`, `agent/tools/index`, `core/Ids`, `core/Clock`, `core/operations/index`, `kernel`,
`plugin-harnesses/Errors`, `plugin-models/Entry`, `plugin-tools/{Builtin,Runtime}`, `sessions`, `storage/Storage`, `storage-mikro-sqlite`. Only
those 15 modules are named to a reader of the docs; examples add 36 distinct specifiers (list in `ex.cjs` output).

## 6. Naming drift

Exported-name census (declared): Ai* prefix: agent 531, core 260, sessions 2, harnesses 1; unprefixed: sessions 502, storage 73, kernel 27.
`I*` interfaces: 111 declared interfaces, all `I`-prefixed (no bare interfaces); by package agent 22, kernel 28, sessions 30, core 7.

- **Prefix by package, not by concept**: `core`/`agent` use `Ai*` (`AiMessage`, `AiAgentRun`, `AiToolAccess`), `sessions` uses `Session*` plus bare
  (`SessionTurn`, `TurnRunner`, `UsageGroup`, `MemoryOrigin`), `kernel`/plugins use bare + `I*` (`IPlugin`, `IKernel`). The same concept appears
  under two spellings: `AiAgentRun` (agent/Run) vs `SessionRun`/`ISessionRun` (sessions/services/Run); `AiToolCallState` vs `SessionToolCall`;
  `AiJobState` vs `SessionJob*`; `AiMemoryStore` + `IAiMemoryStore` (type plus interface for one thing).
- **Same stem, different packages and meaning ("TWINs")**: `AiApproval` (type, agent/records/Messages) vs `Approval` (node class, agent/default);
  `AiAsk` (core/ask) vs `Ask` (node class); `AiTitle` (core/operations) vs `Title` (node); `AiTurnSummary` vs `TurnSummary`; `AiOperationSettings`
  (agent/records) vs `OperationSettings` (core/operations); `AiInput` (core/Client) vs `Input` (bedrock/Embeddings); `IClock`/`Clock` (core/Clock: type
  `Clock`, interface `IClock`, classes `SystemClock`, `ManualClock`, const `systemClock`); `IStorageService` (kernel) vs `StorageService` (plugin-storage
  class) vs `IStorageOptions` (plugin-storage) vs `StorageOptions` (storage).
- **Real cross-package collisions (same exported name, different files)**: 14 names: `AiResolution` and `AiResolutionSchema` (agent/records/Suspension vs
  core/operations/Results: two different types!), `newId` (core/Ids vs sessions/records/Init), `canceled` (agent/engine/Conditions vs core/operations/Call),
  `describe` (agent/engine, kernel/reload/Bundle, sessions), `textOf`, `conversationOf`, `OllamaOptions` (core binding vs plugin-providers), `END`,
  `TRUNCATED`, `merged`, `DEFAULT_CONTEXT_TOKENS`, `DEFAULT_OUTPUT_TOKENS`, `adapter` (3 drivers, intended). Within packages another ~17 duplicates
  are const+type pairs (idiomatic, ignore), plus `CLOSE`, `RESUME`, `CHAT`/`EVALUATION`/`OPERATION` (sessions/Seed vs sessions/graphs).
- **Verbs**: construct: `new*` (28, sessions record factories), `create*` (`createSession`, `createSessionType`, `createTurn`, `createSessionEnv`,
  `createVisibility`), `open*` (`openStorage`; the 5 `openAi*` are a false hit: the OpenAI codecs), `start*` (`startTurn`, `startServing`,
  `startModelGateway`), `boot*` (`bootHarness`), `build*` (`buildClient`), `define*` (`definePlugin`, `defineExtension`), `load*` (3), `registry*`
  (`registryAgent`, `registryClient`, `registryCatalogue`, `registrySkills`, `registryPromptSource`: "build X from the registries"),
  `register*` (`registerHarnesses`, `registerHarnessNames`, `registerGraphKind`). `createTurn` and `startTurn` coexist in sessions; `newSession` (record
  factory) vs `createSession` (service). Recommend: `create*` for service operations, `new*` for pure record factories (keep), `open*` only for
  resource handles, `start*` only for background things, `register*` only for adding to a registry, `from*Registry`/`registry*` documented once.
- `Session*` vs `Sessions` plural: file `services/Sessions.ts` exports `createSession`; `repositories/Sessions` is the port; two `Session` modules
  (`records/Session`, `services/Sessions`). `Support` is a module name in both `sessions/services/Support` and `plugin-harnesses/Support`.

## 7. DESIGN: proposed public entry points

Principle: an entry is a *named module that re-exports stable names*; deep folders stay private. One entry per concern, 3 to 8 per package, no
`index` barrel that exports everything. Suggested subpath names (all under `@agent-harness/<pkg>/...`). Counts are the names consumers/other
packages use today (section 2), a lower bound for each entry.

core (no root today; keep it that way, root would be a 600-name barrel):
- `./messages` = `Messages` + `Caller` + `Ids` (`AiMessage*`, `AiRole`, `AiContent`, `aiMessageFromText`, `AiCaller*`, `newId`, `IdFactory`)
- `./generation` = `generation/index` + `generation/Result` + `generation/Settings` (`AiContext`, `AiGeneration*`, `AiUsage*`, `AiStopReason`, `aiCallError`,
  `isAiCallError`, `AiResolvedTextSettings*`, `AiToolChoice*`)
- `./models` = `models/Capabilities`, `models/Catalogue`, `Pricing` (`AiModelCapabilities`, `textInTextOut`, `supports`, catalogue types)
- `./execution` = `Execution` (`IAiGenerator`, `IAiBinding`) + `Client` + `bindings/Defaults` (`defaultClient`, `buildClient`)
- `./operations` (already `operations/index`), `./ask` (`ask/index`), `./clock` (`IClock`, `systemClock`, `ManualClock`), `./tokens`, `./identity`
- SPI (providers only): `./bindings` (`bindings/index`: Bedrock/Ollama bindings, `bedrock/Models`), documented "for provider plugins".

agent:
- `.` = `Agent`, `Run`, `Request`, `Response`, `AgentIdentity`, `Pricer` (`AiAgent`, `AiAgentRun`, `AiAgentResponse`, `aiAgentResponseOutputText`)
- `./tools` = `tools/Contract` + `tools/Local` + `tools/Builtin` (`tool`, `AiToolAccess`, `AiToolSpec`, `IAiToolRuntime`, `aiToolError`)
- `./harness` (SPI: `IAiHarness`, `AiHarnessRegistry`, `AiHarnessCapabilities`, `drive`), `./records` (wire records, 12+13 importers), `./events`
- `./graph` (SPI for sessions/plugin-agent: `engine/Graph`, `Route`, `Transition`, `default/graphs`, `default/nodes`, `default/Rules`): the one new
  entry that does not exist today and replaces 14 deep leaks.
- `./skills`, `./delegates` (`Delegates`), `./prompts` (`prompts/Source`)

sessions:
- `.` = the store-agnostic service API (`createSessionEnv`, `createSession`, `startTurn`, ... re-exported from `services/*`): this is what
  `examples/Live*.ts` import by file today. `./records` (`records/index`, 25 importers), `./ports` (`repositories/UnitOfWork`, `MemoryQuery`,
  `repositories/index`: storage's SPI), `./search`, `./graphs`, `./trace` (for plugin-trace).

storage: `.` = `Storage` (`openStorage`, `IStorage`, `StorageOptions`, `StorageCapabilities`, `MULTI_PROCESS`), `./driver` (SPI: `orm/mikro/{Begin,Storage}`,
`IStorageAdapter`), `./json`, `./blobs`. storage-mikro-*: `.` only (`adapter`).

kernel: `.` (already a good surface: 71 names, 15 used by plugins, `definePlugin`, `Context`, `Service`, registries, `bootHarness`); add `./testing`
if the in-memory `cordis:` plugin helpers are intended for consumers. harnesses: `.` and `./gateway` (`model-gateway/index`).

plugin-*: see 8. All names above are proposals; the exact lists are generated from the usage table (script `deep.cjs` prints every deep module
with importer counts) and reviewed per package.

### exports map sketch

```
core/package.json     { ".": null?, "./messages": "./src/entries/messages.ts", "./generation": "./src/entries/generation.ts", ... }
agent/package.json    { ".": "./src/index.ts", "./tools": "./src/entries/tools.ts", "./harness": "./src/harness/index.ts",
                        "./records": "./src/records/index.ts", "./graph": "./src/entries/graph.ts" }
```

Prefer thin files under `src/entries/*.ts` (or `src/public/`): each is `export { ... } from "../Messages"` with the stable names listed
explicitly, so the stable list is greppable and a rename is one visible edit. Do NOT point `exports` at a folder index that `export *`s (it leaks
by accident). Add an escape hatch for the library's own tests/tools using a **custom condition**, section 9.

## 8. plugin-* packages

Entries are named by `config/plugins.yaml` (`./packages/plugin-clock/src/System.ts`, i.e. the package form `@agent-harness/plugin-clock/System`);
helpers are imported by package name from sibling entries (layer-rule exception); hot reload `require`s them from the host.
Today: 10 plugin packages = 20 entries (`apply`/default export) + 20 helper files incl. `index` barrels (file-shape check). Rule for the map:

```
"exports": {
  "./System": "./src/System.ts", "./Manual": "./src/Manual.ts",     // ENTRIES: explicit, they are the plugin's public name
  "./shared/*": "./src/shared/*.ts"                                 // HELPERS host-shared: only plugin siblings may import
}
```
Move helpers that are imported by package name (`Errors`, `Runtime`, `Support`) under `src/shared/` (this is also the mechanical marker the
guard test uses; docs/PACKAGES.md already says the helper is "host code, not reloaded by a swap"). Keep `"."` only where a barrel is useful and keep the
existing rule that entries never import the root or another entry. Add a `Public` marker to the plugin's option types (`IHarnessPluginOptions`, ...)
by listing them in a single `./options` entry, since a consumer writing YAML rows needs those types, not the helper modules.
`plugin-agent` has no entry file today (`registryAgent` from `Host`/`Tools` helpers): give it `./Agent` as its only export.
Every plugin entry must ALSO remain importable without the condition (a consumer mounts it).

## 9. Hot reload vs a restricted exports map (tested)

Mechanism (kernel/src/reload): `Bun.build` (cjs, `external: ["@agent-harness/*","zod",...]`) leaves each `@agent-harness/...` import as a runtime
`require`, evaluated through `createRequire(entry)`. A plugin row naming a package specifier (`@agent-harness/plugin-tools/Builtin`) is
located with `Bun.resolveSync` in `Boot.packageSource`, which returns `undefined` if it cannot resolve (the row then silently degrades to a
non-reloaded loader import, and then fails on import).

Experiments on a scratch consumer in `rl/` (Bun 1.4.5, using the real `kernel/src/reload/Bundle.ts::buildPlugin`):

| Case | Result |
|---|---|
| plugin imports an exported path (root + `./models`), external glob on | build OK, load OK |
| plugin imports a path NOT in `exports` (`./internal/Secret`), external glob on | build OK, **load fails**: `load failed: Cannot find module '@agent-harness/lib/internal/Secret'` |
| same, without external | build fails: `Could not resolve` |
| `"./*": "./src/*.ts"` plus `"./internal/*": null` | null pattern honored by Bun runtime, `Bun.build` externals, and `tsc` (v7, `moduleResolution: bundler`: TS2307); a plain host import fails too |
| `"./*": {"harness-source": "./src/*.ts"}` custom condition | internals reachable only with `bun --conditions=harness-source` (also `bun test --conditions=...`, inside a plugin bundle's `require`); tsc with `customConditions` resolves them; `bunfig.toml [run] conditions` and `BUN_CONDITIONS` env are NOT honored |
| `Bun.resolveSync` of a non-exported path | throws -> `packageSource` yields undefined |

Conclusions:
1. The restriction does not break `Bun.build`; it moves the failure to **load time** of a bundle (rollback with `load failed`), i.e. a plugin
   that reaches for a non-public path will pass the build and fail on boot/reload. So every `@agent-harness/*` specifier used by any plugin
   (library plugins, tests/bdd/plugins fixtures, a consumer's own) must be in the map; the guard (section 11) catches it statically.
2. Class identity is preserved: the host and the bundle resolve the same exports key to the same file, so the host's single instance is shared. Do not
   add *two* keys that point at the same file as different conditions with different copies; aliases to one file are fine.
3. `Boot.packageSource` should report "row names a path that the package does not export" instead of returning undefined: make it throw or warn
   (small change, same file).
4. Library's own tests (476 deep test imports) and the in-repo plugins that reach internals need either the custom condition
   (`bun --conditions=harness-source test`, wired in package.json scripts and `tsconfig.base.json` `customConditions`) or a tsconfig `paths`
   mapping. Recommended: the condition, only in this repo's scripts; consumers never pass it. The plugins reload test must also pass the flag (a `bun --conditions` child inherits? needs verifying for spawned `bun` processes in `Consumers.bdd.test.ts`: not tested here).
5. Windows-specific nothing found; paths come back with backslashes from `Bun.resolveSync`, same as today.
6. Test the real thing before rollout: copy the repo, add the maps, run `bun test tests/bdd/Fake.bdd.test.ts` with and without the condition; the
   experiment here proves the mechanism, not the 928 rewritten sites.

## 10. Codemod sketch (deep imports -> entry imports)

Input: a table `old-spec -> (entry-spec)` generated from the entry files (each `src/entries/X.ts` lists `export { A, B } from "../Mod"`; invert it to
`(pkg, Mod, A) -> pkg/entry`). Because names, not files, are the public unit, the codemod is per imported *name*:

1. Parse each tracked `.ts` (use TypeScript 5 `ts.createSourceFile`, `bunx --bun typescript@5` in a scratch folder since the repo's TS 7 has no JS API,
   or `ts-morph`). For every `import|export ... from "@agent-harness/<pkg>/<deep>"` collect names.
2. Group names by their target entry via the table. A deep import of names that map to several entries splits into several statements;
   names not in any entry are reported as "needs an entry or a guard-allowlist" and block the run.
3. Rewrite the specifier text only, preserving `type` modifiers, aliases and comments; sort imports per repo convention (the repo uses plain order; run
   `bun run typecheck` after).
4. Intra-library imports of SPI paths (storage -> `sessions/repositories/*`) rewrite to `sessions/ports`; tests may stay deep (they use the
   condition) and are skipped by default (`--include-tests`).
5. Dry-run mode prints per-package counts and unresolved names; commit per package in graph order (core, agent, sessions, storage, kernel, plugins).
6. Verify: `bun run typecheck`, `bun test`, and the guard (section 11) green.

Mechanical share: of the 404 library deep statements, the 14 `engine/default` ones and ~19 `repositories/*` ones are the only non-trivial
decisions; the rest map 1:1 to the entries above.

## 11. Guard test design (`tests/bdd/GuardSteps.ts` + `invariants.feature`)

Reuse the existing scanner in GuardSteps (it already walks tracked files, skips `.work-*`, and resolves plugin entries from `config/plugins.yaml`).
New scenarios:

1. "a consumer never imports an internal" (FAIL): files in `examples/`, `docs/` code fences, `config/`, `tests/bdd/plugins/*` fixtures and
   a `spikes/`... (every non-library, non-test consumer-like place). Allowed set = the union of each package's `exports` keys resolved to
   files. Fails with `file:line spec (internal of <pkg>; public entries: ...)`.
2. "the library crosses packages only through public or SPI entries" (WARN at first, then FAIL): for each library file, a cross-package specifier
   must be in the target's `exports`; during migration an allowlist file `tests/bdd/surface-allowlist.json` lists `from -> spec` pairs and only
   shrinks (a count that may not grow). Fails on a new deep import; warns on a SEMI use (module in `exports` flagged `"semi"` in a tagged
   comment `/** @surface semi */` on the entry or a sidecar `surface.json`).
3. "exports and files agree": every `exports` target exists; no entry file contains `export *`; every public name is documented (one line
   per entry in the package README / `docs/PACKAGES.md`); names used by `examples/` exist in the map (typecheck also covers this).
4. "plugin helpers": for plugin-*, only `./shared/*` may be imported by name from a sibling, never an entry or the root (generalises the existing
   self-import scenario).
5. "tracked files only": ignore anything under `.work-*` (the scan above showed 1462 stale dirs; the current guard already skips them).
The existing "a package never imports itself by name" stays as is.

## 12. Stability and versioning without a registry

- All 19 package.json say `version 0.1.0`, `private`, no changelog, no tags (`git tag` returns 0). A consumer
  pins the **git commit SHA** of its checkout (workspace/link mode, PACKAGES.md): record it in the consumer repo (`.agent-harness-sha` or a
  git submodule at a SHA). `git dependency` does not work for this monorepo (documented), so do not promise tag-based installs.
- Introduce one repo-level version in the root package.json (`agent-harness 0.x`) and a git tag per release (`v0.2.0`); individual package versions stay
  `workspace:*`. Consumers pin the tag. Add `CHANGELOG.md` at the root with Keep a Changelog sections `Breaking / Added / Changed / Fixed` and one
  line per entry **naming the entry path** (`@agent-harness/core/generation: AiStopReason gains 'refusal'`).
- Breaking-change signal: (1) a `Breaking` heading in CHANGELOG with the old and new import line, (2) the entry's re-export list is the contract, so a
  removal shows in the diff of `src/entries/*.ts` (add a CI/guard check: "entries diff requires a CHANGELOG line"), (3) a deprecation window of one
  tag: keep the old name exported with `/** @deprecated use X (removed in v0.4) */`, (4) bump the 0.x minor for any breaking change; 1.0 only
  when the entries have a release of no breaks.
- Introduce `surface.snapshot.json` (generated by `bun scripts/surface.ts`: every entry -> sorted exported names). The guard fails if it changes without
  `--update`, so a consumer-visible change is always a reviewed diff.
- Tiers: STABLE (entries in the map and listed in docs), SPI (entries labeled "for plugin/driver authors", may change at a minor), PRIVATE
  (not in the map).

## 13. Effort and order

| Step | Work | Size |
|---|---|---|
| 0 | Delete the 1462 stale `.work-*` dirs; fix `Boot.packageSource` to name a missing export | 0.5 h |
| 1 | Generate the per-package usage table from this scan, decide entries and names (`core` first, 4 to 8 entries each) | 1 day |
| 2 | Add `src/entries/*.ts` plus new exports map **additively** (keep `./*`), no behaviour change | 0.5 day |
| 3 | Codemod library + examples + docs onto entries (928 statements, 163 distinct modules), per package in graph order, typecheck each | 1 to 1.5 days |
| 4 | Add the surface guard in warn mode and the allowlist (shrinks); condition wiring (`customConditions`, `--conditions` in scripts) | 0.5 day |
| 5 | Naming fixes that are cheap with the codemod: rename the 14 colliding names (`AiResolution`, `canceled`, `newId`, `describe`), decide a prefix policy (see below) | 1 day, risky |
| 6 | Remove `./*` (switch to the restricted map), tests on the condition, run full BDD (fake + storage + plugins + live where possible), fix breakages | 1 day |
| 7 | CHANGELOG, surface snapshot, rewrite docs/PACKAGES.md "exports convention", simplify `minimal-cli` with a public `scriptedModel` helper in `plugin-providers`/`agent/testing` | 0.5 day |

Total about 5 to 6 working days. Order by dependency: core, agent, sessions, storage, kernel/harnesses, plugins, last the removal of `./*` (step 6),
so every earlier step is reversible. Prefix policy: do not rename 800 `Ai*` types in this work; fix only collisions and write the rule down
(`Ai*` = domain types of core/agent, `Session*` = sessions, `I*` = interfaces, plain = classes), because the public surface sits on these names
and a prefix churn would break every consumer twice.

## 14. Risks and open questions

- The 84 tests-only modules suggest dead or test-fixture-only surface (`INTERNAL-tests-only`): candidates to delete or move into `tests/` before
  deciding entries.
- Docs counts include prose; one more pass is needed to tell "shown as an API" from "mentioned".
- Unverified: spawned `bun` subprocesses in tests need the condition flag; `Consumers.bdd.test.ts` builds a consumer outside the repo and is the right
  regression gate (it should run WITHOUT the condition).
- Unverified: type resolution for consumers through custom conditions in editors (tsc 7 checked only).
- The `storage` <-> driver edge is dynamic; its map must always include the SPI entries; add it to the guard as a known allowed back edge.

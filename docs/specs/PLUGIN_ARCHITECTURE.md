# A plugin architecture for the harness: everything replaceable, on Cordis

Goal: give agent-harness the shape DeepSeek Harness has: a small kernel, every capability a **seam** (a service interface) with
replaceable **providers** (plugins), a deployment assembled from **config rows**, and plugins that load, unload and reload
without restarting the process.

Sources: six reports written from a read-only study of the DeepSeek Harness source, in
`docs/specs/references/deepseek-harness/01..06-*.md` (the clone is in `references/`, ignored by git, at `841f76d3`). Facts below were
spot-checked against the source; each report cites `file:line`. Where a fact is from a secondary article or not found in the
source, it says so. Their API is documented as unstable ("compatibility-breaking changes should be expected").

## 1. What the reference actually is

| Claim | What the source shows |
|---|---|
| "Everything is a plugin, no privileged core" | True **only at process level**. Sessions, tools, agents, system prompt and default model are labelled `core` in their own docs: each has exactly one implementation and no provider seam. The one genuinely swappable piece is the **agent loop**, by dependency inversion (consumers use `ctx.agents`; the loop registers a factory). There is no second production loop. What cannot be replaced: vendored Cordis, the launcher, the boot library, and the **session event vocabulary and format** (`SESSION_FORMAT_VERSION = 4`). |
| A seam | A service definition (interface) + one or more providers + consumers. Example, `llm`: abstract `LlmAdapter` in one package, a provider per vendor in others; the provider is chosen by **which rows are mounted**, then by a default-model row. Duplicate routes are rejected. |
| Cordis services | A second provider of one key in one scope **throws**. Replacing a provider gives it a new identity, so every dependent **unloads and re-applies**, finishing before the old provider's disposer completes. `inject` is **all-required**; the documented workaround for "use it if present" is `ctx.get(name)`. Sibling effects and child plugins are disposed **concurrently**. A failed plugin recovers only through an explicit update. There is no timeout on waiting for dependents. |
| Hot reload | Not in the kernel. The loader/HMR **reaches into Node's private ESM `loadCache`** (via `--expose-internals`), evicts the changed module and everything that imports it, imports the new entries first, then disposes the old plugin and mounts the new one, restoring the old one if either step fails. The kernel, Cordis and loader are in a "declined" set that is never reloaded: that is how class identity survives. Plugins hold no shared classes: they talk through services that dependents look up again. **Node only** (`engines` node 24+); Bun is never mentioned. Tests use mocked module jobs. |
| State across a reload | None handed off. A plugin that is remounted loses its memory unless it persists it. |
| Config | Rows (`id`, `name`, `config`, `group`, `disabled`, `inject`, ...). `name` is imported as a specifier. Layers (base bundle, other bundles, user patch) patch rows **by id**, and an override replaces a row's config whole. About 38 rows even in the "minimal" profile. |
| Session | An **append-only typed event log** with contiguous `seq`, and the rule "anything a model sees must be reconstructable from the log". Fork, resume, replay and the trajectory view are projections of it. Persistence is its own seam (JSONL with a cross-process lock; SQLite opt-in). |
| Jobs and sub-agents | Jobs are **closures** in a process-local registry (they die with the process). Sub-agents are not jobs: a child has its own durable session. Delivery: a busy owner gets an inject, an idle owner a follow-up turn. A child's approval policy is **pinned to `never`**: its asks are refused. |
| Safety | Safety is itself a plugin pipeline (pre-execute, approval, guards that can only tighten, execute, post-execute). Two coarse knobs (sandbox mode, approval policy), no per-tool read/write class. Plugins are **full-trust in-process code**; nothing found that protects the guards from other plugins. Their `SAFETY.md` is 27 lines of disclaimer. |
| Creator mode | Turns on the existing plugin-manager tool, a read-only runtime-inspect tool and a documentation skill with templates. The agent writes a bundle, then `install_bundle` (profile lock, manifest snapshot, install, validate, hot-mount; a failed install restores the manifest). No tests on the created plugin, no post-load health check, no rollback of a loaded-but-bad plugin. |
| Traces and evaluation | The log is the trace and the trajectory view is a projection. **No derived reports or findings.** Regression baselines are recorded sessions replayed without keys. No judge, no run archive, no baseline comparison. |

## 2. What this means for us

**We can copy:** the seam pattern; config rows with bundles and by-id patching; the Cordis semantics (scoped lifecycle with
reversible effects, services by key, dependents re-applied when a provider is replaced); "import new first, swap second, restore
on failure"; the inspect tool; the skill-plus-templates authoring pattern; recorded-session replay as a regression baseline; the
guard rule that guards may only tighten.

**We cannot copy as is:** their hot reload. It depends on Node's private module cache. Our measurements on Bun: a cache-busted
import reloads only the entry module; `bun --hot` reloads everything but gives every class a new identity. So reload here needs a
different technique (section 4).

**We should not copy:** their trust model (full-trust plugins, one approval per install, no allow-list, no protection of the
guards), the `core`-that-is-not-a-seam while claiming "no core", the unbounded wait for dependents, a child pinned to "never", jobs
that are closures and nothing else, and the Proxy and shadow-context machinery of Cordis (`isolate`, `intercept`).

**Where we are already ahead:** once-only job delivery keyed to the origin turn; approvals that escalate to the origin session;
per-tool read and write classes; relational storage behind ports with a conformance suite; protected paths and a gate for
self-editing (designed, docs/specs/SELF_EDITING_AND_TRACES.md).

## 3. The target shape

**Kernel (never reloaded).** Cordis (a pinned vendored copy), plus the things whose class identity must be shared: our value types
(messages, context, settings, errors: today `packages/core/src`), the service **definitions**, and the boot code. Be honest about it in
the docs: the kernel is Cordis, the value types and the service interfaces. Everything else is a plugin.

**Seams** (a service key, an interface, a default provider):

| Seam | Provider examples | Today |
|---|---|---|
| `models` | bedrock, ollama, ... (catalogue = `config/model_labs.yaml` and `config/model_providers.yaml`) | `core/bindings`, `core/client`, `core/models` |
| `storage` | mikro over libsql (the default), mikro over sqlite, mikro over postgres, ... | `db/` (the registry and the mikro adapter), `packages/storage-*` |
| `sessions` | the turn runner, journal, queue | `sessions/services` |
| `agentLoop` | our graph engine | `agent/engine`, `agent/default` |
| `harness` | own loop, Claude Code, Pi | `agent/harness`, `harnesses/` |
| `tools` | local, MCP, built-in, sub-agents, jobs | `tools/`, `agent/Delegates` |
| `approvals` | session asks with escalation, an auto reviewer | `sessions/services/SessionApprovals`, `tools/Approval` |
| `jobs`, `subagents` | local, session-stored | `tools/Jobs*`, `sessions/services/SessionJobs`, `SessionSubAgents` |
| `operations` | title, summarize, classify, facts | `operations/` |
| `traces` | writer, store, analysis, viewer | `sessions/Trace`, to build |
| `config` | files, layers | `config/`, to build |

**Config rows** assemble a deployment: one file lists the plugins to mount, with bundles and profile patches by id (`dump-config`
shows the resolved tree). The two model files (`model_labs.yaml`, `model_providers.yaml`) are what the `models` and `providers` rows load.

**Packages.** Each seam's definition in a small package, each provider in its own, in bun workspaces. A deployment installs only
what its rows name. That answers "must every database driver be installed to use one": no. Installing on demand (a plugin manager) needs a
trust policy first: an allow-list, pinned versions and a per-plugin permission statement, because the reference has none.

## 4. Hot reload on Bun (needs a spike)

Two mechanisms, used for different things, plus the process boundary:

1. **T0 data**: a row's config changes, or a file under `config/` changes. Remount that plugin only (Cordis update). No code reload.
2. **T1 plugin code**: bundle the changed plugin with `Bun.build` into a versioned file, with the **kernel and shared libraries marked
   external**, and import it by a unique path. That gives the plugin a fresh dependency graph while the kernel's classes keep their
   identity (our version of their "declined set"). Then the Cordis swap: import first, dispose the old, mount the new, restore on
   failure. **Rule:** plugins never share classes with each other; they use service interfaces and plain data validated by schema.
3. **T2 kernel**: process swap (docs/specs/SELF_EDITING_AND_TRACES.md, and the atomic-process design).

Both 1 and 2 depend on the same discipline: state lives in the store, so a remounted plugin loses nothing it cannot rebuild.

**Cordis semantics to design around:** no optional `inject` (use `ctx.get`), no duplicate provider in a scope (replace = dispose then
provide), concurrent sibling disposal (no cross-plugin ordering assumptions), failed plugins need an explicit update, and
**add a drain timeout** for dependents, which Cordis lacks.

## 5. Safety in a plugin world

Safety plugins must not be reloadable by the plugin they judge. So: the **guard pipeline stays in the kernel's protected set**
(guards may only tighten, never grant); the approval service and the protected-paths list cannot be unmounted by a row or by a
plugin; plugins declare the permissions they need and a person approves that statement at install; the self-edit gate and trace
analysis are protected paths. Their finding that "never" is decided inside the service before any listener runs is the right idea,
and we extend it to the whole guard set.

## 6. Steps, each with an acceptance test

| Step | Delivers | Acceptance |
|---|---|---|
| **P0 spikes** | (a) Cordis kernel running on Bun (provide, inject, replace, dispose; check its licence and pick vendored vs npm); (b) the bundle-per-plugin reload on Bun: a changed dependency is fresh, the kernel's class identity is kept | A scenario that reloads a plugin 50 times with no leak and no stale dependency |
| **P1 kernel and first seams** | A `Context`, the service definitions, and three low-risk seams wrapped as plugins with no behaviour change: `clock/ids`, `models`, `storage` (`openStorage` becomes provider selection by row) | The existing suite is unchanged and green; swapping the storage provider is a config change |
| **P2 config rows** | Rows, bundles and profiles in files, `dump-config`, replacing environment variables and ad hoc setup | A profile builds the same deployment as today's defaults |
| **P3 the remaining seams** | tools, harness, agentLoop, approvals, jobs, subagents, operations, traces as seams; the loop replaceable by a stub in a scenario | A scenario runs a turn on a replaced loop and a replaced harness |
| **P4 reload and inspect** | T0 and T1 reload, a runtime-inspect tool, our plugin manager behind our gate and protected paths | Edit a tool and see the next call use it; a broken plugin leaves the old one mounted |
| **P5 packages** | Workspace packages per seam and provider; install only what rows name. **Started with the storage seam:** core keeps the ports, the registry (`PACKAGES` in `packages/storage/src/Storage.ts`) and MikroORM over libSQL (the default); MikroORM over SQLite and over PostgreSQL are `packages/storage-mikro-*`, each with its own dependencies, imported by name only when that database is chosen (docs/STORAGE.md) | A clean checkout installs and runs with one ORM: core typechecks and its tests pass with `packages/` absent |

P0 first: nothing else should be designed further until we know the kernel runs on Bun and that reload keeps class identity.

## 7. Decisions needed

1. Vendor Cordis (pinned, as DeepSeek does) or depend on the published package? Licence and API stability decide.
2. Is in-process plugin reload (T1) required, or are process swaps enough for code, with only config reloaded in place?
3. Which seams first beyond `clock`, `models` and `storage`?
4. Are you comfortable with an explicit kernel that includes the value types, instead of claiming "no core"?
5. Package split: before P3, or after the seams are proven?

## 8. P0 results: Cordis on Bun (measured)

Run in `spikes/cordis-bun` (README there has the table and how to reproduce). Bun 1.4.5, `@deepseek-ai/cordis` 4.1.0, MIT, published
on npm, so no vendoring is needed for the kernel or the loader.

- **The kernel runs on Bun as published** (7 of 7 checks): services by key, a consumer that waits for its provider, replacement that
  re-applies dependents, duplicate providers refused, registrations undone on disposal, waterfall middleware, failure isolation.
- **The config-row loader runs on Bun**: create, update of config, and remove mount, remount and dispose plugins by module specifier.
  `update` to a different module `name` does not remount; remove and create does.
- **Code reload: their HMR does not work out of the box on Bun** (it mounts but did not reload). The loader on plain source files
  reloads stale code and dependencies, as our earlier measurement predicted.
- **The bundle swap works**: bundle the changed plugin with `Bun.build`, kernel external, then remove and create its entry. The new
  code and a **fresh dependency** load, and the shared kernel keeps its class identity. The kernel must be imported through a bare
  specifier: a relative external was inlined, which would lose identity.
- **50 swaps were correct and cost +11 MB RSS**, because Bun never evicts old modules. Cap reloads per process and swap the process
  periodically.

So P0 is answered for the plan in section 4: the kernel and loader are usable now, and reload needs our own bundle-and-swap step.
Still open: growth over hundreds of swaps, why `update` ignores `name`, and cleanup of open handles on swap.

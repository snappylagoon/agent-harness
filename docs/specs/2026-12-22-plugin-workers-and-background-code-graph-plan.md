# Multi-threaded plugin workers and background code-graph indexing: incident investigation and plan

Status: Plan (investigation complete, implementation starting 2026-12-22). Root-cause analysis of the desktop freeze in session `ddb12e4c-cb18-4403-a723-a6856626f701` and concrete design for (1) general multi-threaded background workers (`ctx.pluginWorkers`) and workspace discovery (`ctx.pluginWorkspaces`) available to both core and community plugins, and (2) off-thread background `code-graph` indexing with `/code-graph` action commands and automatic start when opening a git project. Extends [the code-navigation plugin plan](2026-12-22-code-navigation-plugin-plan.md).

---

## 1. Incident investigation: session `ddb12e4c-cb18-4403-a723-a6856626f701`

Read-only inspection of `%APPDATA%\com.agentharness.desktop\agent.db`, `logs\host.log`, `logs\sidecar.log`, `logs\sidecar-stderr.log`, and `managed-desktop\deployment-backup-20261222174932\work\code-graph\` established an exact timeline and five compounding root causes.

### Timeline (2026-12-22 UTC)

| Time (UTC) | Evidence | Fact |
|---|---|---|
| `17:25:36.657Z` | `session_turns` (`69c60ac0-...`), `sidecar-stderr.log` | Turn 2 failed immediately at step 1 before any tool call (`secret_store_unavailable` on `secret:gateway:outsystems` in generation 171, build `33ec1bbb`). |
| `17:35:19.885Z` | `sidecar.log` (generation 173, `pid: 23084`, build `86c20831`) | Managed desktop restarted with local gateway profile; Turn 3 (`ceff3532-754b-463c-a294-c40a4a07ae90`) began at `17:35:32.801Z` on Project `Agha` (`31992216-2f7c-44ba-bd47-72074f334b06`). |
| `17:41:23.793Z` | `session_tool_calls` step 28 (`call_9254669770438607903`) | **Visible tool error:** model called `load_tools({ server: "agha", tools: ["code_graph"] })` and received `unknown_server: No MCP server named 'agha'. Available: agha:tools, mcpvault.` (`isError: true`). |
| `17:41:31.638Z` | `session_tool_calls` step 29 (`call_18301202455996360883`) | Model retried `load_tools({ server: "agha:tools", tools: ["code_graph"] })` and succeeded (`Loaded: code_graph`). |
| `17:41:43.087Z` | `session_tool_calls` step 30 (`call_14659333000781248909`) | Model invoked `code_graph({ op: "explore", query: "listWaiting itemsOf SessionRowTitle RowIndicator StateDot AttentionState" })`. |
| `17:41:43Z – 17:49:44Z` | `host.log` (`pid: 23084`), `55a5776ed19a7fb3.sqlite` | **Total sidecar event-loop freeze (~8 minutes):** `host.log` recorded zero lines after `17:41:33.915Z` (not even the 30 s `memory` heartbeat timer could fire). `55a5776ed19a7fb3.sqlite` was opened at `17:41` with `0` committed rows. |
| `17:49:44.772Z` | `host.log` (`pid: 50888`), `sidecar-stderr.log` | User restarted the frozen app; generation 175 swept turn `ceff3532-...` (`cause=worker_lost`, tool call marked `abandoned: "the turn's process stopped before this call finished"`). |

### Five root causes confirmed in code and disk artifacts

1. **Synchronous indexing on the main host event loop (`CodeGraphService.ts:ensureIndexed`):**
   `code_graph` ran `SqliteGraphStore.indexCheckout` (`readdirSync`, `readFileSync`, `Bun.Transpiler`, regex CST extraction, cross-file resolution, and SQLite bulk inserts) synchronously inside the main sidecar JavaScript thread. While running, HTTP routes, WebSocket heartbeats, turn cancellation, and UI requests were completely starved.
2. **Wrong root selected for project-bound sessions (`CodeGraph.ts:38-55`):**
   `collectTargets` read `row.entry.workspace({ conversationId })` before `folders({ conversationId })`. For Project `Agha` (`workspace: null`), `workspace()` returned `project.root_path` = `%APPDATA%\com.agentharness.desktop\projects\agha` (whose SHA-256 prefix is `55a5776ed19a7fb3`, matching `55a5776ed19a7fb3.sqlite`!). That directory is the project's **container folder**, not its linked git repository (`C:\Users\U005345\orca\agent-harness`)—and it contained **13 nested full git worktrees** (`swarm-worktrees/ugp-*` and `workspaces/unified-git-panel/agent-harness`) plus `chrome-profile/`, multiplying the scan to ~80,000+ files.
3. **Unbounded directory walk across nested git worktrees, Tauri resources, and 376 KB generated files (`SqliteGraphStore.ts:68-78`):**
   Even inside a single checkout of `agent-harness`, `walk` descended into `.claude/worktrees/` (6,282 files across nested worktrees with `.git` pointers) and `apps/agent-harness-app/src-tauri/resources/` (3,699 bundled files), and ran full body call-regex extraction on `packages/openrouter/src/generated/zod.gen.ts` (`376 KB`, ~1.8 s per worktree copy).
4. **Relative `./code-graph` resolved inside ephemeral `managed-desktop/deployment/work/` (`config/plugins.desktop.yaml`):**
   In the managed desktop, `process.cwd()` is `managed-desktop/deployment/work/`, which rotates into `deployment-backup-<timestamp>` on every engine update instead of persisting under `AGENT_HARNESS_DATA_DIR` (`%APPDATA%\com.agentharness.desktop`).
5. **`load_tools` server-name friction (`packages/agent/src/Catalog.ts:336`):**
   The catalog header prints `agha:tools (on demand):`, causing models to guess `server: "agha"` and hit `unknown_server` (`isError: true`) on their first attempt.

---

## 2. Recommended architectural decisions

| # | Decision | Choice | Why |
|---|---|---|---|
| **R1** | General multi-threaded worker seam for **all** plugins (core & community) | Add **`PluginCapability.Workers = "workers"`** (`auto` for `bundled`, `ask` for `user` / `marketplace` / `self_edited`) gating **`ctx.pluginWorkers`** (`IPluginWorkersService`), backed by one universal registered Bun Worker bootstrap (`WorkerId.PluginTask` in `packages/core/src/Workers.ts`). | `BundleGuards.test.ts` forbids ad-hoc `new Worker(` in plugin code, and community plugins are not known at sidecar compile time. A single host-owned `PluginTaskWorker` loads either bundled task modules or path-validated community worker modules (`isInside(pluginDir, entry)`) in real OS worker threads, enforcing capabilities, concurrency caps, timeouts, and instant termination on unmount or grant revocation. |
| **R2** | General workspace & persistent storage access for **all** plugins | Add **`PluginCapability.Workspaces = "workspaces"`** (`auto` for `bundled`, `ask` for `user` / `marketplace` / `self_edited`) gating **`ctx.pluginWorkspaces`** (`IPluginWorkspacesService`). | Gives any authorized core or community plugin (1) a durable per-plugin directory `<hostDataDir>/plugin-storage/<pluginId>` (never `process.cwd()` and never `.agha/` inside user repos), (2) accurate `sessionRoots` / `projectRoots` returning real `project_repos` / worktrees rather than project container folders, and (3) `onProjectOpened` notifications when git projects or folders open. |
| **R3** | Slash command surface | Register **`/code-graph`** (`CommandKind.Action`, `access: "read"`, sub-actions `start` default, `status`, `rebuild`, optional `[repo]`) on `ctx.commands`. | Runs host action code directly with zero LLM call and zero token cost; auto-unregisters if `code-graph` is disabled. |
| **R4** | Auto-start on git project / folder open | Trigger `onProjectOpened` fire-and-forget from `projects.get` / `projects.orchestrator.ensure`, `projects.create`/`add`/`addRepo`, `projects.workspaces.create`, and `workspace.folders.add` / `session.folders.add` (when `.git` exists). | Opening a project with git repos warms the index in a background worker thread (`0 ms` added to UI navigation; 60 s freshness cooldown on repeated `projects.get`; complete no-op when `code-graph` is disabled). |
| **R5** | Non-blocking `code_graph` tool behavior during active builds | Never index on the main thread. If a repo has an older snapshot while `refreshing`, serve it immediately; if its very first build is in flight, `await` the worker promise up to `2,500 ms` (with `AbortSignal`), then return non-error `state: building (done/total)` guidance telling the agent to use `file_read`/`grep` while the worker finishes. | Guarantees `code_graph` can never freeze a turn or block the host event loop even on a 50,000-file monorepo. |

---

## 3. Platform seam design: `ctx.pluginWorkers` and `ctx.pluginWorkspaces`

### 3.1 Capabilities and trust policy (`packages/kernel`)

Added to `PluginCapability` (`packages/kernel/src/Capabilities.ts`), `ENFORCED_CAPABILITIES` (`CapabilityCtx.ts`), and `CAPABILITY_POLICY` (`Trust.ts`):

| Capability wire string | Enum key | Scope | `bundled` | `user` | `marketplace` | `self_edited` | Enforced in `guardCtx`? |
|---|---|---|---|---|---|---|---|
| `"workers"` | `PluginCapability.Workers` | none | `auto` | `ask` | `ask` | `ask` | **Yes** — checked on every `runTask` / `pool` call; revoking terminates active workers |
| `"workspaces"` | `PluginCapability.Workspaces` | none | `auto` | `ask` | `ask` | `ask` | **Yes** — checked on every `storageDir`, `sessionRoots`, `projectRoots`, `onProjectOpened` call |

*(Note: this complements `isolation: worker` in `2026-12-18-plugin-worker-isolation-spec.md`. `isolation: worker` isolates untrusted `network`/`fs` plugins behind an RPC `ctx`; `ctx.pluginWorkers` lets any in-process core or community plugin offload multi-threaded CPU/SQLite workloads across 1..N worker threads without blocking the host event loop.)*

### 3.2 Worker pool state machine & protocol (`packages/host/src/workers/`)

Both `PluginWorkers.ts` and `PluginTaskWorker.ts` live in `packages/host/src/workers/` and register `{ id: WorkerId.PluginTask, source: "packages/host/src/workers/PluginTaskWorker.ts", bundled: "PluginTaskWorker", sibling: "PluginTaskWorker.ts" }` in `packages/core/src/Workers.ts`. Because `sibling` sits in the same directory in source mode and `BuildSidecar.ts --registered-workers` emits `PluginTaskWorker.js` beside the bundle in packaged mode, `workerUrl(WorkerId.PluginTask, import.meta.url)` works uniformly in `bun test`, managed desktop `--script` builds, and `--compile` binaries.

**Worker task dispatch & resolution rules:**
1. **Core / bundled plugins:** Pass `{ module: "@agent-harness/plugin-code-graph/IndexTask", exportName?: "runIndexTask" }`. Resolved in `PluginTaskWorker` via a registered task-module map (with dynamic `import(module)` fallback in dev/tests).
2. **Community / user / path plugins:** Pass `{ entry: "./worker.js", exportName?: "default" }`. The host resolves `entry` relative to that plugin's own manifest folder (`manifestFolderOf`) and enforces `isInside(pluginFolder, resolvedEntry)` before handing the absolute file path to `PluginTaskWorker` (`outside_plugin_root` refused closed).
3. **Multi-thread concurrency & affinity:**
   - Each plugin can request `maxThreads` (`1..4`, default `2`), bounded by a host-wide semaphore (`maxGlobalThreads = 8`).
   - Tasks may carry an optional `affinityKey` (for example `familyId` in `code-graph`): tasks with the same `affinityKey` serialize so two threads never contend on the same SQLite writer, while tasks with different keys run concurrently on separate threads.
4. **Lifecycle state machine (`WorkerSlotPhase`: `idle | busy | stopping | terminated`):**
   - Supports streaming `{ kind: "progress", requestId, data }` messages from worker to plugin callback.
   - `AbortSignal` or `timeoutMs` (default `120_000 ms`, max `600_000 ms`) sends `{ kind: "cancel", requestId }` and terminates hung workers cleanly (`worker.terminate()`), failing open requests with `worker_cancelled` or `worker_timeout`.
   - Unmounting the plugin, revoking `PluginCapability.Workers`, or calling `host.dispose()` terminates all slots owned by that plugin immediately.

### 3.3 `ctx.pluginWorkspaces` contract (`packages/kernel/src/Services.ts`, `packages/host/src/PluginWorkspaces.ts`)

```ts
export const WorkspaceRootKind = { Git: "git", Folder: "folder" } as const;
export type WorkspaceRootKind = (typeof WorkspaceRootKind)[keyof typeof WorkspaceRootKind];

export interface IPluginWorkspaceRoot {
  readonly name: string;
  readonly rootPath: string;
  readonly kind: WorkspaceRootKind;
  readonly projectId: string | null;
  readonly isWorktree: boolean;
}

export const ProjectOpenReason = {
  ProjectOpened: "project_opened",
  ProjectChanged: "project_changed",
  WorkspaceCreated: "workspace_created",
  FolderAdded: "folder_added",
} as const;
export type ProjectOpenReason = (typeof ProjectOpenReason)[keyof typeof ProjectOpenReason];

export interface IPluginProjectOpenedEvent {
  readonly reason: ProjectOpenReason;
  readonly projectId: string | null;
  readonly roots: readonly IPluginWorkspaceRoot[];
}

export interface IPluginWorkspacesService {
  storageDir(pluginId: string): string;
  sessionRoots(sessionId: string | null): Promise<readonly IPluginWorkspaceRoot[]>;
  projectRoots(projectId: string): Promise<readonly IPluginWorkspaceRoot[]>;
  listGitRoots(): Promise<readonly IPluginWorkspaceRoot[]>;
  onProjectOpened(pluginId: string, listener: (event: IPluginProjectOpenedEvent) => void): () => void;
}
```

- **`storageDir(pluginId)`**: Returns `<hostDataDir>/plugin-storage/<sanitizedPluginId>` (created on demand). In the desktop app, `hostDataDir` is `%APPDATA%\com.agentharness.desktop`, so indexes survive sidecar deployments and restarts, while user git repositories remain untouched.
- **`sessionRoots(sessionId)`**:
  - If bound to a Project: returns the active task-folder worktrees (when `workspace !== null`) or `project_repos` (`path`, `name`, `kind`)—**never** `project.root_path` (`%APPDATA%\...\projects\<slug>`).
  - If a standalone Chat: returns the chat's reachable folders (`host.sessionReach(sessionId)`), probing `existsSync(join(path, ".git"))` to tag `kind: "git"` vs `"folder"`.
- **`notifyProjectOpened` triggers in `packages/host`:**
  - `hostGetProject` & `ensureProjectOrchestrator` (`ProjectOpenReason.ProjectOpened`, filtered to `kind === "git"`, debounced per project/root so UI polls don't spam listeners).
  - `hostCreateProject`, `hostAddProject`, `hostAddProjectRepo` (`ProjectOpenReason.ProjectChanged`).
  - `hostCreateProjectWorkspace`, `hostRecreateProjectWorkspace` (`ProjectOpenReason.WorkspaceCreated`).
  - `workspace.folders.add` & `session.folders.add` (`ProjectOpenReason.FolderAdded`, when `.git` exists in the added folder).

---

## 4. `plugin-code-graph` upgrades

### 4.1 Background job coordinator (`CodeGraphJobManager.ts` + `IndexTask.ts`)

1. **Extended `RepoIndexPhase` state machine (`IndexState.ts`):**
   Adds `Queued = "queued"` (`Unindexed | Failed | Contended -> Queued -> Building -> Ready`, and `Ready -> Refreshing -> Ready`), tracking `pendingFollowUp: boolean` (a derived/variant fact on `Building`/`Refreshing` when new dirty notifications arrive mid-build) and `filesDone` / `filesTotal` progress forwarded from `IndexTask.ts` via `reportProgress`.
2. **Off-thread `IndexTask.ts`:**
   Runs inside `PluginTaskWorker` via `ctx.pluginWorkers.runTask({ module: "@agent-harness/plugin-code-graph/IndexTask", affinityKey: familyId, payload: ... })`. Opens `SqliteGraphStore` (writer) in the worker thread, emits progress every 100 files, commits WAL, closes its writer handle cleanly, and returns `{ snapshot, cacheHits, parsedFiles, earlyCutoff }`.
3. **Read-only host queries (`CodeGraphService.ts`):**
   The main thread **never** calls `indexCheckout`. It opens `SqliteGraphStore` with `{ readonly: true }` to serve `explore`, `impact`, `outline`, and `status` in `<15 ms` once a snapshot exists.
   - If `phase === "unindexed"`, `explore`/`impact` enqueues a background job, awaits settlement for at most `waitMs` (default `2,500 ms`), and if still `queued`/`building`, returns structured non-error YAML guidance (`state: building`, `progress: "320/1420 files"`, `"Background indexing is running on a worker thread; use grep/file_read for this step or retry code_graph shortly"`).
4. **EventBus status notifications (`ctx.pluginEvents`):**
   Publishes `plugin.code-graph.job_changed` on `queued`/`building`/`ready`/`failed` transitions when `events_publish` is granted.

### 4.2 Walker & extractor hardening (`SqliteGraphStore.ts`, `TsJsExtractor.ts`)

1. **Nested `.git` boundary stop:** During directory traversal, any subdirectory (`relPath !== ""`) containing a `.git` entry (file or directory) is skipped completely—preventing `.claude/worktrees/*`, `swarm-worktrees/*`, `workspaces/*`, or nested git clones from ever being merged into an ancestor scan.
2. **Expanded skip set & generated-file fast path:**
   - Skips `resources`, `out`, `build`, `coverage`, `.next`, `.turbo`, `chrome-profile`, `swarm-worktrees`, `managed-desktop`, `webview`.
   - Files flagged by `isGeneratedPath(relPath, headSample)` exceeding `64 KiB` (such as `zod.gen.ts` at 376 KiB) record exported top-level declarations or `MissedReason.TooLarge` instead of deep regex body-reference scanning—reducing single-repo `agent-harness` cold indexing to ~1–2 seconds inside the worker thread.

### 4.3 `/code-graph` slash command (`Commands.ts`)

Registered on `ctx.commands` (`PluginCapability.ContributeCommands`, `CommandKind.Action`, `access: CommandAccess.Read`, `modelInvocable: false`):
- `/code-graph` or `/code-graph start [repo]`: queues background worker jobs for all git roots of the current session's project/chat (or all known git projects if run outside a bound session) and returns per-repo status (`started`, `already_running`, `up_to_date`).
- `/code-graph status [repo]`: reports phase, `filesDone/filesTotal`, symbol/edge counts, `headSha`, and persistent SQLite path.
- `/code-graph rebuild [repo]`: queues a forced rebuild (`force: true`).

### 4.4 `Catalog.ts` `agha` server alias

In `packages/agent/src/Catalog.ts`, if `load_tools` receives `server: "agha"` and no connected MCP server has `id === "agha"` while `HOST_TOOL_GROUP` (`"agha:tools"`) is present, normalize `server` to `"agha:tools"` so models never burn an error turn loading host/plugin tools.

---

## 5. Swarm vertical slices (`pw0` to `pw4`)

| Slice | Owner / Files | Verification |
|---|---|---|
| **`pw0` — Kernel capabilities & contracts** | `packages/kernel/src/{Capabilities,Trust,CapabilityCtx,Services,index}.ts`, `packages/core/src/Workers.ts` (`WorkerId.PluginTask`), `packages/agent/src/Catalog.ts` (`"agha"` → `"agha:tools"` alias) | Kernel capability, `CapabilityHome`, `BundleGuards`, and `Catalog` unit tests pass. |
| **`pw1` — Host multi-threaded `PluginWorkers` & `PluginWorkspaces`** | `packages/host/src/workers/{PluginWorkers,PluginTaskWorker,BundledTasks}.ts`, `packages/host/src/PluginWorkspaces.ts`, `packages/host/src/Host.ts`, `packages/host/src/methods/{Projects,WorkspaceFolders,SessionFolders}.ts` | Tests proving: (1) bundled AND external community/path plugins run concurrent tasks across multiple Bun Worker threads, (2) `capability_denied` when ungranted, (3) workers terminate on unmount/revoke, (4) `sessionRoots` returns real `project_repos` (never `project.root_path`), (5) `onProjectOpened` fires on git project open. |
| **`pw2` — Walker hardening & off-thread `IndexTask`** | `packages/plugin-code-graph/src/store/SqliteGraphStore.ts` (nested `.git` boundary stop, skip dirs, >64KB generated cap), `packages/plugin-code-graph/src/IndexState.ts` (`Queued` phase + `pendingFollowUp`), `packages/plugin-code-graph/src/IndexTask.ts`, `packages/plugin-code-graph/package.json` (`./IndexTask` export) | Tests proving nested `.git` worktrees are skipped, `agent-harness` indexes cleanly in <3 s in a worker thread, and main-thread event-loop drift stays `<50 ms` during indexing. |
| **`pw3` — `CodeGraphJobManager`, `/code-graph` command & auto-start** | `packages/plugin-code-graph/src/{CodeGraphJobManager,Commands,CodeGraphService,CodeGraph,Tool,Formatter,index}.ts`, `packages/plugin-code-graph/plugin.json`, `config/plugins*.yaml`, `docs/CODE_GRAPH.md`, `docs/PLUGIN_CAPABILITIES.md` | End-to-end tests: `/code-graph` (`start`, `status`, `rebuild`), automatic background start when opening a git project (and no-op when plugin is disabled), non-blocking `state: building` tool response during initial build, and sidecar `--script` bundle proof! |

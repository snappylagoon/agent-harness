# DeepSeek Harness: jobs, subagents, storage, schedule, goal, team, workflow

Source root: `references/deepseek-harness/packages` (paths below are relative to it). Read-only study; nothing was run.

## 1. Jobs (`jobs/jobs`, `jobs/jobs-local`, `jobs/tool-jobs`)

**A job is a closure plus a record, not data.** `JobSpec.run(job): JobHooks` is a synchronous starter that returns `{cancel(reason), done: Promise<JobOutcome>}` (`jobs/jobs/src/types.ts:164-219`). The producer owns the resources; the registry owns id (`<kind>-<16hex>`), status (`running|stopping|completed|killed|failed`), a bounded output ring and a model read cursor. `JobOutcome.result` is a value handed to the model once on its first read after settlement (types.ts:85-89). Workflows and subagent-like reports use this. Example producer: `workflow/tool-workflow/src/index.ts:278-317` calls `jobs.start({kind:'workflow', owner: parent.id, toolCall, run})`.

**Who runs it.** The in-process `LocalJobRegistry` (`jobs-local/src/index.ts`), one per process. Limits: `maxConcurrentJobsPerOwner` 10, no queueing; at capacity `start()` throws `JOB_LIMIT_REACHED` (`index.ts:237`). `start()` also refuses when no controller serves the owner (`JOB_CONTROLLER_UNAVAILABLE`, index.ts:222). Loading `tool-jobs` is what attaches a controller.

**Persistence: none for the job itself.** "Jobs managed by the shipped in-process registry die with the harness process" (`jobs/jobs/README.md:57`); "Live registry records disappear when the harness process exits; persisted lifecycle events remain" (`jobs-local/README.md:67`). Only two log-only session events survive: `job/registered` and `job/settled` (id, owner, kind, label, startedAt/finishedAt, status, `cause`, `producerReported`, `toolCall`) (types.ts:53-65). `job/settled` "may follow `turn/end`" and may be lost on shutdown; consumers must treat a missing settle as incomplete (`docs/subsystems/jobs.md:29-31`). The contract is declared in-process: a durable backend "must reshape identity, restart, ownership, and observation semantics" (`jobs/jobs/README.md:129`).

**Result delivery (`tool-jobs/src/index.ts:372-413`).** On `settled`, unless `cause==='teardown'`, owner missing, `awaited`, or the model itself killed it:
```ts
const owner = ctx.get('agents')?.get(event.job.owner)
...
if (delivery === 'wakeup' && owner.status === 'idle') { owner.followup(message) ...return }
owner.inject(message)
```
So: busy owner gets an `inject` (lands in the next step inbox; the turn cannot close with it pending); idle owner gets a `followup` (a new turn). Output is inlined in the notice if the whole stream is under `inlineOutputBytes` (2048), otherwise the notice says "Read its output with job_output". Dedup is by suppression, not an id key: `awaited` flag on the settle event, `killedByModel` set, `releasedReads` claims, and `job_output` withdraws a pending notice from the inbox (index.ts:533). `maxConsecutiveWakes` caps self-exciting wake chains; user input resets it. Notices pending on an idle owner are lost if the owner is disposed (`tool-jobs/README.md:181`). A documented hole: a settle in the driver's retirement window is injected and nothing wakes (README:178). There is no "continuation of the origin turn" concept; a wake is just a new turn.

**Model controls.** `job_output(job_id, wait?, timeout_ms?)` (consuming read; wait default 30 s, cap 600 s; a wait yields early to a user steer, `[status: running, user steered]`), `job_list`, `job_kill(job_id, reason?)`.

**Cancellation/timeouts.** `kill` calls producer `cancel`, marks `stopping`, settles `killed` when `done` resolves (`jobs-local` kill path; `types.ts:164-170`). Wait timeouts never cancel the job (`deadline()` in `index.ts:520`). No per-job runtime timeout was found; "workflow-ptc: no overall elapsed deadline" (`workflow-ptc/README.md` summary). Teardown: owner/service disposal cancels, awaits, and force-fails a throwing cancel as `teardown` (index.ts:707-728). A cancel that returns without settling `done` stalls teardown and holds a slot forever (`jobs-local/README.md:146`).

**Ownership:** fenced by owner `SessionId`; ids are predictable so the owner check is the boundary (jobs README:71-73). Archiving a session kills its jobs via the workspace archive admission (`jobs/jobs/README.md:92`).

## 2. Subagents (`subagent/*`)

**Start.** Not a job. A `SubagentManager` (`subagent/subagent/src/manager.ts`) does `startActivation({provider,label,name?,prompt,parent,signal,delivery})` and returns `{childId,name,messageId,result,dispose}` (`docs/subsystems/subagent.md:39-80`). The `subagent` tool (`tool-subagent`) returns `started subagent <name>` immediately and the child runs detached; a settlement notice follows (`tool-subagent/README.md`, "Managed delegation"). Providers register on `ctx.subagents`: `spawn` (fresh in-process child), `fork` (seeded with parent's completed-turn prefix), plus out-of-process `acp`, `codex`, `claude-code`, `dsh-sdk` (run once, no follow-ups).

**Session model.** A local child gets its own durable Session and a real `Agent` on the same Cordis context; spawn "never sees the parent conversation" (`subagent-spawn-in-process/src/index.ts:37`), fork copies the prefix as `seed`. The parent log gets a `subagent/catalog` fact (membership recorded once; no status) and the child log gets a `subagent/descriptor` (log-only). Result is a one-time completion message via `notifySettlement` (`manager.ts:1324-1339`): `sendWaking(parent, msg, parent.status==='idle' ? 'queue' : 'steer')`; it is dropped if the parent is no longer live. Parent delivery needs persistence. Children are continuable via `send_message`, cold-resumable (`tool-subagent-control`: `list_agents`, `send_message`, `wait_agent`, optional `interrupt_agent`). Names are unique per creator, `lead` is the root; full name is a slash path (`subagent/README.md:67-72`).

**Budgets / depth.** `maxDepth` (default 1; 0 forbids) via host setting or tool config, checked in `resolveChildDepth` (`child-agent.ts:49-58`, `SubagentDepthError`). Concurrency `maxActiveSubagents` 8 per tree, no queue, `ACTIVATION_LIMIT_REACHED` (`subagent/README.md:53-59`). Child inherits parent provider/model/effort/`maxTokens` (`child-agent.ts:91-113`). I found no token or cost budget shared from lead to child ("Slots are process-local and do not constrain cumulative Session history or token usage", README:59).

**Permissions/approvals: the opposite of ours.** There is no escalation chain. At creation the manager captures the parent's explicit sandbox-mode override and pins the child's approval policy to `'never'` (`child-agent.ts:219-273`):
```ts
approvalPolicy: parent.ctx.get('approval') === undefined ? undefined : 'never',
...childSession.append('approval/policy', { policy: overrides.approvalPolicy, source: 'delegation' })
```
`never` makes every ask resolve `rejected` deterministically (`docs/subsystems/approval.md`). The child's system text: "operations that require approval are rejected automatically" and it must report the limit to the lead (child-agent.ts:165). External children are unattended with fixed native modes (`codex permissionMode: never`, `claude-code dontAsk`, `acp permission: reject|allow`). Subagents also cannot open plan review (`plan-mode/README.md:190`).

**Trace visibility.** Child sessions are ordinary sessions; the parent catalog (`subagentCatalog` projection) lists them, `listDescendants()` walks catalogs recursively, and the web client can open/continue children (not studied deeply). Lifecycle events `subagent/start`/`subagent/end` are observe-only (README:272). External runs have no child session.

**Limits they state:** process-local residency, no cross-process mailbox, no replay of accepted-but-unlogged messages (README:270-271).

## 3. Storage (`storage/*`, session persistence)

Two separate seams.
- **Session event logs**: `ctx.sessionPersistence` (abstract, `SessionHandle` read/append/flush/close). Default provider JSONL (`session-persistence-jsonl`, zstd frames, torn-tail recovery, kernel-backed lease across processes). A SQLite provider exists (`session-persistence-sqlite`), opt-in ("shipped profiles continue to use JSONL"), one row per event, WAL, one writer per session; an earlier SQLite provider was removed in favour of JSONL-only and later returned (`.agents/notes/implemented/architecture/2026-11-25-sqlite-event-rows-and-derived-tables.md:71`, I could not read the removal note itself). Constraint: "All processes writing imported Sessions must use the SQLite provider"; mixed builds must not write one DB.
- **Everything else** (schedule tasks, workspace records): `ctx.storage` hub + `ctx.storageDomain`. Interface (`storage/storage/src/backend.ts`): `StorageBackend{kv?: KvFacet, close()}`, `KvFacet.open(descriptor)->KvUnit{loadAll,putRecord,deleteRecord,deleteRecords,setGlobal,close}` over opaque JSON. Domains declare `{name,version,compatibleVersions,layout:'single'|'per-record',tables}` with zod schemas (`storage-domain/src/spec.ts`). Reads are served from memory; writes queue on one chain per domain, reach durability, then mutate memory, then emit `domain/changed`. Backends: `json` (files under a required `root`, 0o700) and `sqlite` (one DB, JSON text per row, WAL default, synchronous `node:sqlite`). Routing per domain by config, backends mount side by side. Cost of plugging a third backend: implement the KV facet and pass `storage/tests/contract.ts`; no query facet, so no SQL over domains (SQLite just stores JSON text, `schedule/README.md` "Storage format").
- **Concurrency**: JSON "no cross-process write locking, last-completion wins" (`storage-json/README.md:143`); SQLite "no busy-wait or retry policy... cross-process coordination is out of scope" (`storage-sqlite/README.md:131`); domain change events are in-process only (`storage-domain/README.md:146`); session seam guarantees single writer only per backend instance (`session-persistence/README.md:152`).

## 4. Schedule / goal / team / workflow / plan / todo / subprocess

- **schedule** (`schedule/schedule/src/index.ts:230`): `ScheduleService`, `static inject=['agents','sessions','storageDomain','sessionPersistence']`. Tasks (after/at/every/daily/weekly/cron/rrule) persist in the `schedule` domain (json file or sqlite); tools `schedule_create/list/view/edit`. Delivery targets: existing session, `new_once` (reserved id, created on first fire), `new` per run. A fire does `agent.followup(message)` then awaits `sessions.flush` and records a receipt (`runtime.ts:363-396`), so a receipt means "durably in inbox", not "model finished". Restart catch-up delivers only the latest missed occurrence. Management-change notices use `inject` (never open a turn).
- **goal**: one event-sourced objective per session (`goal/change` events, compare-and-set), round cap 256; `goal-round-driver` re-queues turns in the same session while idle and armed; "activation is process-local" and re-disarms on every `agent/created` (`goal/README.md:97-99`). Does not spawn agents.
- **team** (`team/agent-team`): a durable shared task board on top of the subagent tree (CAS claims, dependencies, advisory file-overlap warnings, journal in session log); no locks, one checkout, no automatic ownership release (README:196-202). Team mode is a per-root-session flag, default off.
- **workflow** (`workflow/*`): JS scripts with `agent()/parallel()/pipeline()`, run in a sandboxed Node process; each `agent()` is a subagent with `delivery:'caller'` (no parent notice). Foreground blocks; `run_in_background` registers a `workflow` job. "No journaling or resume"; a restart cannot continue a run (`workflow/README.md:127`).
- **plan/todo**: state is session-log events (`todo/write` snapshot; plan mode flag survives resume and fork). Todo is single-owner; no subagent scope.
- **subprocess** (`subprocess/*`): `ctx.subprocess` seam for explicit-argv spawn with a managed process range (systemd scope on Linux, Windows Job, weaker fallback) and bounded output with spill files. `tool-bash` background mode is the main jobs producer (`shell/tool-bash/src/background.ts`).

## 5. How each is a plugin

Plugins are Cordis plugins exporting `name`, `inject`, `Config`, `apply(ctx, config)`. Service key = abstract `Service` subclass or `ctx.<key>`:
`ctx.jobs` (abstract `JobRegistry`; loading a second implementation throws, which is how you replace it; `jobs-local` is the default); `tool-jobs` injects `['tools','jobs','systemPrompt']` (`tool-jobs/src/index.ts:34`) and attaches a controller; `ctx.subagents` (registry of named providers; replace by loading a different provider and pointing `tool-subagent` `provider:` at it; each tool row selects one provider); `ctx.storage`/`ctx.storageDomain` (hub plus forms; backend choice is `storage-domain` config `backend`/`routes`); `ctx.sessionPersistence` (abstract; JSONL or SQLite); `ScheduleService`, goal, agent-team inject `agents`, `sessions`, `sessionProjections`, `subagents`, `storageDomain`/`sessionPersistence` as listed above. Optional services are read opportunistically with `ctx.get(...)` (e.g. `approval`, `sandboxPolicy`, `jobs`).

## Compared with our design

| Topic | Theirs | Ours | Which is better and why |
|---|---|---|---|
| What a job is | Closure + hooks `{cancel, done}`, registry-owned ring buffer, process-local | In-process closure started by a `background: true` tool | Same core. Theirs adds output ring, pull sources, progress line; ours is simpler. Theirs does not remove the restart gap either. |
| Result delivery | Busy: `inject` into next step; idle: `followup` new turn; dedup by awaited/killed/claim flags; wake cap | Once, by job id: steer into running turn, or continuation turn, or new turn | Ours is stronger: an idempotency key and a three-way rule tied to the origin turn, versus ad hoc suppression and a known stranded-notice hole. Their wake cap is a useful guard. |
| Job persistence | Only log-only `registered/settled` events; may be lost | (per our docs) to be compared | Their weak settle persistence is a gap; do not copy. |
| Sub-agents | Detached activations with own session, catalog fact in parent, completion notice; not jobs | Tools, each a child session linked to the parent turn | Equivalent shape. Ours links child to a specific parent turn and is a tool call; theirs is a tree with names, `send_message`, cold resume, external providers. |
| Approvals | Child pinned to `never`, asks auto-rejected; no escalation | Escalate up the parent chain to the origin session | Ours is better for capability (child can do work that needs consent); theirs is safer and simpler for unattended runs. |
| Budgets | depth cap, per-tree concurrency cap, inherited maxTokens | (see our docs) | Their depth and slot caps are easy wins; no shared token budget exists in theirs. |
| Storage | Hub of KV backends (json, sqlite) for sidecar data; session log via separate seam (JSONL default, SQLite opt-in) | Repository ports with drizzle/mikro adapters over sqlite/libsql/postgres by URL | Ours is better for real queries and Postgres/multi-process; theirs has no query facet and no Postgres. Theirs has stronger on-disk format versioning and torn-tail recovery. |
| Schedule | Domain-stored tasks, deliver by `followup` to a session | n/a in scope | Their receipt-after-flush semantics are worth reading. |

## Ideas worth taking

1. `awaited` flag on the settle event, so a completion collected by a waiting caller is not announced again.
2. `maxConsecutiveWakes` cap on self-triggering continuation chains, reset by user input.
3. Per-owner job concurrency limit with a clear failure message, no queueing.
4. Producer-supplied `outputLimitBytes` bounding each model-facing read or notice; inline small output in the notice, else point at the read tool.
5. Teardown rule: a throwing `cancel` force-fails the record as `teardown` so disposal never deadlocks, and teardown settles produce no notice.
6. Archiving a session stops its jobs and children (archive admission).
7. Per-tree `maxActiveSubagents` and `maxDepth`, enforced before startup, persisted in the child header so a resumed parent cannot reset depth.
8. `compatibleVersions` on storage units: readers accept mixed generations, writes stamp the current version.
9. Receipt semantics "acknowledges a durable inbox write, not model completion" for scheduled delivery.

## Things they do not solve that we do

- Delivery keyed by job id and tied to the origin turn (continuation turn rule); they only have inject-or-wake, with a documented stranded-notice window.
- Approval escalation from child to origin session; theirs hard-rejects.
- Relational or networked storage (Postgres, libsql) behind ports; no cross-process write safety for JSON or SQLite domains.
- Durable job execution across restarts: they explicitly do not offer it either, so this only counts if our design does.
- A child linked to a specific parent turn; their linkage is parent session plus catalog.

## What we should not copy

- Pinning children to `approval: never`; it removes delegated work that needs consent.
- Delivery dedup by several side sets (`killedByModel`, `releasedReads`, `suppressedSettlements`); complexity grew because there is no idempotency key.
- A consuming single-cursor read as the only model read surface.
- Hub plus per-form registry for storage if repository ports already cover it; their KV facet is opaque JSON with no queries.
- Workflow runs with no journal or resume.

## Open questions I could not answer from the source

- Exact contents of the removal note for the first SQLite session provider (file `2026-08-30-jsonl-only-session-persistence.md` was not present at the linked path).
- How the web client renders a child session trace (not read; `ui-jobs` and subagent web notes were not opened).
- Whether any per-job runtime timeout exists in producers such as `tool-bash` (not read).
- How parent turn cancellation propagates to running children beyond the `signal` and archive-admission path (only partially read in `manager.ts`).
- Whether child token or cost usage is aggregated to the lead anywhere (`token-meter` was out of scope).

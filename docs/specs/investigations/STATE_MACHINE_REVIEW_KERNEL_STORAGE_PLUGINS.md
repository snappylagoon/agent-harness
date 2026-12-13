# State-machine review: kernel, storage, plugins, files and extractors, bindings, plugin-like tools

Status: investigation (2026-12-03, branch `feature/review-kernel-storage-plugins`, from main `5ff82bc`). Read-only: no source, test or config changed. Line numbers are of that commit.

The question: does the architecture follow state-machine patterns (enum states, `switch`, no rogue booleans)? This report covers `packages/kernel`, `packages/storage` and the three drivers, every `packages/plugin-*`, file ingest (there is no `packages/files` or `packages/extractors`: ingest lives in `packages/sessions/src/files`, `packages/sessions/src/services/SessionFileIngest.ts`, `packages/plugin-extractors`), `packages/core/src/bindings` (plus the `StreamAssembler` they all use) and the plugin-like tools in `packages/agent/src/tools` (the Local runtime job lifecycle is another reviewer's).

## Top 5 findings

1. **A plugin's status has no stored state: `kernel.snapshot()` derives it from five stores, and the derivation lies.** `Boot.ts:482-488` computes `status` from `row.enabled`, `importFailures`, `viaReloader`, the loader entry's fiber and a numeric-indexed `FIBER_STATES` array (`Boot.ts:175`, two entries both `"unloading"`, fallback `?? "unloading"`). A reloader row whose rollback could not put the old code back is deleted from the reloader (`Reloader.ts:279`) but still sits in `rows` and `viaReloader`, so it reports `loading` for ever; `loading` also means "being swapped now". An enabled row with no fiber reports `disabled`. Bug risk now.
2. **`Kernel.mount/unmount/replace/sync/reload` are not serialised per plugin id** (only the `Reloader` has a queue, `Reloader.ts:327`). `unmount` during the `await loader.import` in `start` finds no entry, deletes the row, and then `start` goes on to `loader.create`: a mounted plugin with no row and invisible to `snapshot()` (`Boot.ts:547-580` vs `592-605`). Two `replace(id)` calls double-start. `dispose()` has no state: `mount`/`add` after dispose run on a dead root (`Boot.ts:534`, `Reloader.ts:154`). Bug risk now.
3. **`McpRuntime` encodes `Closed | Opening | Open` as `session`, `opening`, `specs`, plus a `depth` counter** (`agent/src/tools/Mcp.ts:91-94`), and `depth` can go negative: `aclose()` during an `open()` in flight decrements (`:124`), then the failed `open()` decrements again in its `catch` (`:115`), so the next two openers are counted as one and the first `aclose` drops the session under the second. The same shape: `Lifetimes.open()` twice overwrites `stack` and leaks the first stack (`agent/src/tools/Union.ts:41-45`). Bug risk now (low odds).
4. **The stream assemblers are phase machines held in nullable fields and `started`/`failure` locals.** `StreamAssembler` (`core/src/generation/Streaming.ts:137-141`: `stopReason|null`, `usage|null`, `failure|null`, `Block.closed`) and `streamWithRetry` (`bindings/Retry.ts:63-64`) rely on runtime order checks to refuse impossible combinations; the failure codes are string literals (`"stream_out_of_order"` 9 times, not in `AiErrorCode`), the `switch (delta.kind)` has no never-default, and two bindings drop unknown input silently (ollama `messageOf`, `Chat.ts:188-210`; bedrock `deltasFromEvent` ends with `return []`, `Converse.ts:~450`). Maintainability, one silent-drop risk.
5. **File ingest has a real enum (`FileIngestState`) but no transition function, and the "last good set" machine is hand-built four times.** Ingest state is five columns (`ingestState`, `ingestAttempts`, `ingestError`, `ingestClaimedBy`, `ingestClaimedUntil`, plus `ingestedAt`, `unitCount`); the transitions are raw SQL (`storage/.../repositories/Files.ts:99-155`) and an `if/else` ladder on `result.kind` (`SessionFileIngest.ts:203-221`); `ingestFileNow` re-derives "may I claim" by hand (`:324-326`). The commands, skills, models and prompts directories each re-implement "keep the last good version, refuse the bad one" with different state (3 maps and an unbounded `told` set in commands; a silent `catch { return; }` in skills and models). Maintainability.

## 1. Catalogue of state machines

Legend: **E** = explicit enum or union plus a function or `switch`; **I** = implicit (booleans, nullable fields, maps, strings).

| # | Entity | States | Where | E/I |
|---|---|---|---|---|
| 1 | Kernel (root) | booted, watching, disposed | `Boot.ts:197-230`, `dispose` `:534` | I (`watching` bool; no disposed state at all) |
| 2 | Plugin row (loader path) | enabled-pending, loading, active, failed(import), failed(fiber), disabled, unloading | `Boot.ts:103`, `:466-502`, `:547-605` | I: `PluginStatus` is a string union but only an output; derived |
| 3 | Plugin row (reloader path) | adding, applied, swapping, rolled-back, lost, removed | `Reloader.ts:10-18`, `:154-291`; `Boot.ts:200-203` | half: `ReloadStatus` explicit, "mounted now / lost" is `plugins.has(id)` |
| 4 | Reloader | idle, watching, disposed (+ queue) | `Reloader.ts:99-100` | I (2 booleans) |
| 5 | Config file watch | unwatched, armed, debouncing, syncing, error | `Boot.ts:217-225`, `:345-372` | I (timer, watcher, queue, `configError`) |
| 6 | Registry entry | absent, registered, removed | `Registry.ts:49-72` | I (local `removed` closure flag; it is a true 2-state) |
| 7 | `watchFiles` | disarmed, armed | `Watch.ts:36-67` | I (`watchers.length > 0`) |
| 8 | Commands directory, per file | absent, good, good+refused, never-good+refused | `plugin-commands/src/Directory.ts:132-183` | I (3 maps and a set) |
| 9 | Skills / models / prompts directory | same idea, 3 more copies | `plugin-skills/src/Directory.ts:116-123`, `plugin-models/src/Files.ts:26-35`, `plugin-prompts/src/Directory.ts:101-150` | I |
| 10 | Storage handle | open, closed | `storage/.../Storage.ts:24-129` | I (no state; `close()` leaves `this.unit`) |
| 11 | Unit of work | idle, in-transaction (+ busy, abandoned) | `storage/.../Unit.ts:41,82-88,119,146` | I (`active` bool: a real 2-state; fine) |
| 12 | Connection (libSQL/sqlite) | healthy, broken, replaced | `storage-mikro-libsql/src/Driver.ts:49-62,72-103`; `Begin.ts:16` | I (`broken` flag set from outside, redefined with `Object.defineProperty`) |
| 13 | File ingest | pending, extracting, ready, failed, unsupported, skipped | `sessions/src/records/File.ts:19-27` | **E** enum; transitions in SQL (`Files.ts:99-155`) and a ladder (`SessionFileIngest.ts:203-221`) |
| 14 | Extraction of one file | `ready | ended | retry | left` | `SessionFileIngest.ts:77-81` | **E** discriminated union, consumed by `if/else` not `switch` |
| 15 | Extractor worker | spawned, answered, errored, closed, timed out | `sessions/src/files/Extractor.ts:215-246` | I (`done` flag + `finish`: correct single-settle latch) |
| 16 | Stream assembler | open, stopped, usage-seen, failed, finished | `core/src/generation/Streaming.ts:112-300` | I (3 nullable fields, `Block.closed`) |
| 17 | Stream retry | opening, streaming, failed-retry, failed-final | `core/src/bindings/Retry.ts:58-81` | I (`started`, `failure` locals) |
| 18 | Stream encoder (harness gateway) | blocks open/closed, ended | `harnesses/.../codecs/Anthropic.ts:380-410` | I but `switch` is exhaustive by the return type |
| 19 | MCP runtime | closed, opening, open (+ refcount) | `agent/src/tools/Mcp.ts:91-161` | I |
| 20 | Tool lifetimes | closed, open | `agent/src/tools/Union.ts:36-52`, `Lifetime.ts:7-37` | I (nullable `stack`) |
| 21 | Tool batch | running, stopped, closed | `agent/src/tools/Execution.ts:119-200` | I (`stopped` public, `closed`, `wake`) |
| 22 | Auth seam | unconnected, connected | `plugin-auth/src/Auth.ts:107,150` | I (`runtime: null` means "not yet"; audits dropped silently while null) |
| 23 | Secret redactor | empty, clean, dirty | `plugin-secrets/src/Redactor.ts:80-109` | I (`matcher` null + `dirty`) |
| 24 | Provider catalogue | stale, fresh | `plugin-providers/src/Resolve.ts:57-60` | I (`snapshot` array compare; fine) |

Diagrams of what the code does today (dashed = not in the code as a state).

```mermaid
stateDiagram-v2
    [*] --> Importing: mount(row)
    Importing --> ImportFailed: import / fileOf throws (importFailures)
    Importing --> Loading: loader.create
    Loading --> Active: fiber ready
    Loading --> Pending: inject not met
    Pending --> Loading: service appears
    Loading --> FiberFailed: apply throws (fiber._error)
    Active --> Swapping: reloader.swap (reloader rows)
    Swapping --> Active: applied
    Swapping --> Active: rolled-back, old code back
    Swapping --> Lost: rolled-back, old code did NOT come back
    Active --> [*]: unmount
    note right of Lost
      reported as "loading" by snapshot();
      Reloader forgot it, Kernel.rows did not
    end note
```

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Pending: attach (extractor + files.ingest)
    [*] --> Skipped: attach (otherwise)
    Pending --> Extracting: claimIngest (lease)
    Extracting --> Ready: writeReady
    Extracting --> Failed: ended(failed) / attempts >= max
    Extracting --> Unsupported: ended(unsupported)
    Extracting --> Pending: retry (timeout), lease lapsed, releaseIngest
    Skipped --> Ready: ingestFileNow
    Pending --> Ready: ingestFileNow
```

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Opening: open() (depth+1, connect)
    Opening --> Open: session set
    Opening --> Closed: open fails (depth-1)
    Opening --> Closed: aclose() during open (drop)
    Opening --> Closed: ...then open() catch depth-1 AGAIN
    Open --> Open: open() (depth+1)
    Open --> Closed: aclose() with depth 1
```

Last diagram: the third edge out of `Opening` is the double decrement of finding 3.

## 2. Rogue boolean and nullable-field clusters

Counts (script in the Honest limits section): in the reviewed area, 9 type/class/interface blocks hold 2 or more boolean fields (3 hold 3 or more). Repo-wide, 48 blocks and 19 with 3 or more. Of the area's 9, only 2 are lifecycle flags (`Reloader`, `AiToolBatch`); the rest are options or capability bags. The real clusters hide in nullable fields, maps and `let` locals, which that count cannot see; they are listed here by hand.

| # | Cluster | File:line | States really encoded | Impossible combinations allowed |
|---|---|---|---|---|
| A | `Kernel.rows` + `viaReloader` + `importFailures` + `lastReload` + loader entry/fiber + `Reloader.plugins` | `Boot.ts:198-228`, `:466-502` | Phase per row (see diagram 1) | row in `viaReloader` but not in `Reloader.plugins` (the Lost state); `importFailures` set and a live fiber; row removed while `start` is mid-`import`; `enabled` false and a loader entry still present after a failed `loader.update` |
| B | `Kernel.watching` + `Reloader.watching` + root symbol `WATCHING` + `configWatcher` + `configTimer` | `Boot.ts:217-223`; `Reloader.ts:99`; `Watch.ts:13-22` | `Unwatched | Watching` (two kinds: sources, config file) | four copies of one bit, set in sequence (`Boot.ts:346-348`, `:375-380`); second `watch({config})` is silently ignored (`:349`) |
| C | `Reloader.watching` + `disposed` | `Reloader.ts:99-100` | `Idle | Watching | Disposed` | `disposed` is read only in `syncWatchers` (`:336`); `add`/`reload` after dispose still mount |
| D | `Kernel` has no disposed state | `Boot.ts:534-544` | `Booted | Disposed` | `mount`, `replace`, a queued `configQueue` job, a pending `reloaded()` sweep can run after `dispose()` |
| E | `StreamAssembler.stopReason` + `usage` + `failure` + `Block.closed` | `Streaming.ts:138-141,112-122` | `Open | Stopped | UsageSeen | Failed` | `usage != null && stopReason == null` is refused at run time only (`:181`); it cannot be written the other way round only because `add` checks first |
| F | `streamWithRetry`: `started`, `failure` | `Retry.ts:63-64` | `Opening | Streaming | FailedRetry | FailedFinal` | `attempts = 0` yields nothing, not even an error; `pause()` is not given `baseDelay`/`maxDelay` here (`:80`) though `withRetry` passes them (`:46`) |
| G | `McpRuntime.session` + `opening` + `specs` + `depth` | `Mcp.ts:91-94` | `Closed | Opening | Open(n)` | `depth > 0` with no session and no opening; `depth < 0` after close-during-open; `specs` kept while `session` null (cleared only in `drop`) |
| H | `Lifetimes.stack` | `Union.ts:37-52` | `Closed | Open` | `open()` twice leaks the first stack (no guard) |
| I | `AiToolBatch.stopped` + `closed` + `wake` | `Execution.ts:122-135,193-200` | `Running | Stopped | Closed` | `stopped` is public and writable; `wake` is one slot, so two concurrent `results()` calls lose a wakeup |
| J | `SessionFile`: `ingestState` + `ingestAttempts` + `ingestError` + `ingestClaimedBy` + `ingestClaimedUntil` + `ingestedAt` + `unitCount` | `sessions/src/records/File.ts:60-81` | the machine in diagram 2 | `extracting` with `claimedBy = null`; `ready` with `ingestError != null` or `unitCount = 0` and `ingestedAt = null`; `pending` with a lease still set (only `releaseIngest` and the SQL clear it); `failed` with `unitCount > 0` (cleared only on the `ended` branch, not `recordIngestFailure`, `Files.ts:143`) |
| K | commands directory: `good` + `registered` + `told` | `plugin-commands/src/Directory.ts:132-134,160-166` | per file: `Absent | Good | GoodButRefused | NeverGoodRefused` | `told` is never pruned: a file fixed and then broken the same way is not announced again; a refused file in `good` is registered under a path-keyed id and not told apart from a good one |
| L | commands `watch === true && !isWatching(ctx)` chooses the watcher at apply time | `Directory.ts:193-199` | `FollowAlways | FollowWhenKernelWatches` | the mode is fixed at mount from a runtime flag (`kernel/watching` can change later): `unwatch()` stops a desktop engine that asked for always-on |
| M | `AuthService.runtime` null until `connect()` | `plugin-auth/src/Auth.ts:107,150,207` | `Unconnected | Connected` | `audit()` and the chain's `emit` silently do nothing before `connect` (`this.runtime?.emit ?? null`): lost token events with no sign |
| N | `AuthFacts.launchConfigured: boolean | null` | `Auth.ts:86` | tri-state boolean: `NoLauncher | LauncherEmpty | LauncherSet` | the `null` meaning is only in a comment |
| O | `SecretRedactor.matcher` null + `dirty` | `Redactor.ts:80-109` | `Empty | Clean | Dirty` | `matcher == null` and `dirty == false` with names present: handled by `||`, a redundancy rather than a bug |
| P | `MikroStorage.unit` (shared) + no closed state | `Storage.ts:31,78-92,94-101` | `Open | Closed` | `unitOfWork()` after `close()` hands out the cached unit on a closed ORM |
| Q | `MikroUnit.active` | `Unit.ts:41,119,146` | `Idle | InTransaction` | `rollback()` sets `active = false` before the awaited rollback; if it throws and there is no `replacement` (SQLite family), the unit says idle while the connection may still hold the transaction (`:146-152`) |

Proposed shapes.

```ts
// kernel: one record per row, one transition function; snapshot() reads it
export const PluginPhase = {
  Importing: "importing", Loading: "loading", Pending: "pending", Active: "active",
  Swapping: "swapping", Failed: "failed", Disabled: "disabled", Lost: "lost", Unloading: "unloading",
} as const;
export type PluginPhase = (typeof PluginPhase)[keyof typeof PluginPhase];
type PluginRecord =
  | { phase: typeof PluginPhase.Failed | typeof PluginPhase.Lost; row: IPluginRow; via: Via; error: string }
  | { phase: Exclude<PluginPhase, "failed" | "lost">; row: IPluginRow; via: Via };
function next(record: PluginRecord, event: PluginEvent): PluginRecord { switch (event.kind) { /* ... */ default: return assertNever(event); } }
```

- Kernel: replace the five stores with `Map<string, PluginRecord>` plus a per-id promise chain (`serial(id, work)`), so mount/unmount/replace/reload of one id run in order and `unmount` during `start` waits. `dispose()` sets `KernelPhase.Disposed` and every public method throws one named error. No stored column is involved.
- `McpRuntime`: `type Conn = {k:"closed"} | {k:"opening"; attempt; waiters:number} | {k:"open"; session; specs}`; the refcount is a field of `opening`/`open`; `aclose` of the last holder is the only edge to `closed`.
- `StreamAssembler`: `phase` enum `Open | Stopped | UsageSeen | Failed` and a table of the delta kinds legal in each phase; the out-of-order check becomes one lookup instead of three `if`s (`Streaming.ts:157-163`).
- File ingest: add `ingestTransition(file, event)` in `sessions/src/records/File.ts` (pure, returns the patch; the SQL in `Files.ts` becomes the atomic form of the same table). `FileIngestState` already exists. No new column; the claim fields stay. A discriminated union on the record (`{ingestState: "extracting"; claimedBy: string; claimedUntil: Date} | ...`) would make A/J impossible to build; a stored-column migration is not needed because the columns are unchanged (this repo's `createSchema` adds tables, not columns).
- Directory plugins: one `LastGoodSet<K, V>` helper in `@agent-harness/kernel` (see section 6).

## 3. String-typed or magic-valued states, ladders, swallowing defaults

Counts (areas as in the header; "repo" = all of `packages/`):

| Measure | Area | Repo |
|---|---|---|
| TypeScript files scanned | 231 | 708 |
| `switch` statements | 12 | 60 |
| ... with a never/assertNever default | 7 | 22 |
| ... with a `default:` that is something else | 3 | 25 |
| ... with no `default:` | 2 | 13 |
| `if / else if` chains comparing to string literals | 8 | 30 |
| literal compares `status|state|kind|phase|mode|stage === "..."` | 55 | 258 |
| `assertNever(` uses | 7 | 22 |
| copies of `assertNever` | 2 (`core/src/Never.ts:5`, `apps/agent-harness-app/src/lib/Never.ts:5`) | same |

Findings:

- **`FIBER_STATES` numeric array** (`Boot.ts:175`): a status read by index from Cordis' numeric fiber state, with two `"unloading"` entries and an `?? "unloading"` fallback (`:488`). A new Cordis state would be reported as `unloading`. It also reads Cordis' private `_error` (`:624`). Use a `switch` over a typed Cordis state, `assertNever` at the end.
- **`PluginStatus`, `ReloadStatus`, `ReloadResult.stage`, `IPluginSnapshot.via`** are string unions, not `as const` objects (`Boot.ts:103,115`; `Reloader.ts:10-30`); call sites compare to the literal (`Boot.ts:312,560,610`: `"applied"`, `"loading"`). Consumers outside the kernel (the doctor, the app) cannot import the names.
- **`ReloadStatus` is consumed by `result.status === "applied"` ladders**, never by a `switch`: adding a status would compile everywhere (`Boot.ts:312,330,560`).
- **`failure()` classifies the stage by `message.startsWith("build failed")`** (`Reloader.ts:76-79`): a state recovered from text.
- **Stream failure codes are string literals**: `"stream_out_of_order"` (9 uses), `"incomplete_stream"`, `"missing_usage"`, `"incomplete_block"`, `"inconsistent_stream"` in `Streaming.ts:171-255`, while `AiErrorCode` already has `IncompleteStream` and `MissingUsage` (`core/src/ErrorCodes.ts:46,54`): a second spelling of the same wire code, and exactly what `tests/guards` is for.
- **Silent drops**: `ollama/Chat.ts:188-210` handles `text` and `file` parts of a user message with `if/else if` and no `else`: a `cache_point` or `tool_use` part there vanishes; `bedrock/Converse.ts:~450` ends `deltasFromEvent` with `// messageStart and anything new` `return []`; `Converse.ts:stopReason` maps an unknown stop reason to `EndTurn` (`STOP_REASONS[...] ?? EndTurn`). Each is a documented choice, but none says which kinds it knows; a table plus `assertNever` for the closed side (our own `AiContent`) and an explicit `Unknown` branch for the open side (Bedrock's wire) would keep the leniency and make it visible.
- **`Converse.ts:238 blockOf`** has a `default:` that returns `UnsupportedContent`: good behaviour but not compile-checked against `AiContent`; `assertNever` would be the same at run time and a compile error for a new kind.
- **`SessionFileIngest.ts:203-221`**: `if (kind==="ready") ... else if "ended" ... else if "retry" ... else` (the last `else` is `left`): a fifth `Result` kind would fall into `left`. `switch (result.kind)` with `assertNever`.
- **`plugin-harnesses` / `ClaudeCode.route`** (`harnesses/src/bindings/ClaudeCode.ts:219-240`) is an `if/else if` ladder on `provider.protocol` strings, with a local `modelEndpoint` boolean beside it; same pattern, not read to the end.
- **Duplicated hand-written lists**: `PACKAGES` and `DATABASES` (`storage/src/Storage.ts:108-137`) are two maps over the same three names; `CAPABILITIES` is repeated per driver (fine, they differ).
- **Hand-listed states**: `ingestStateAtAttach` and `ingestFileNow` list `Pending|Skipped` / `Extracting + lapsed` as "claimable" (`SessionFileIngest.ts:324-326`), duplicating the SQL of `claimIngest` (`Files.ts:99-122`).

## 4. Unguarded illegal transitions, races, idempotence, partial failure

| # | Scenario | Where | What happens | Fix |
|---|---|---|---|---|
| 1 | `unmount(id)` while `start(id)` awaits `loader.import` | `Boot.ts:547-580`, `592-605` | `stop` finds no entry, row deleted, then `loader.create` mounts it: orphan plugin, absent from `snapshot()` | per-id serial queue; `Importing` phase checked after each `await` |
| 2 | two `replace(id)` | `Boot.ts:424-433` | both `stop`, both `start`; second `loader.create` throws or duplicates | same queue |
| 3 | `watch` event (`Reloader.flush`) vs `kernel.replace(id)` | `Reloader.ts:370-382`, `Boot.ts:424` | `Reloader` serialises only its own work; `replace` goes through `stop` -> `reloader.remove` and `start` -> `reloader.add` in separate queue slots, a swap can run between them | one queue owned by the kernel, reloader work enqueued on it |
| 4 | rollback that cannot restore (`Reloader.swap`) | `Reloader.ts:274-281` | `plugins.delete(id)`; kernel row stays; `snapshot` says `loading`; `kernel.reload(id)` heals it by falling to `replace` (`Boot.ts:322-326`), nothing else does | `Lost` phase; surface in `doctor` |
| 5 | double `dispose()` / use after dispose | `Boot.ts:534`; `Reloader.ts:235` | idempotent by luck (empty maps); `mount`/`add` after dispose mount onto a disposed root; a queued `configQueue` sync (`Boot.ts:356`) runs after dispose | `Disposed` phase, guard in every public method |
| 6 | `reloaded()` fires `void this.sweep().catch(() => undefined)` | `Boot.ts:314` | a sweep can overlap `dispose()` (`rmSync` of the cache while it sweeps); the error is swallowed | await in `dispose` or cancel |
| 7 | `sync()` is not atomic | `Boot.ts:435-460` | parse first (good), but unmounts happen before creates; a throw in `replace` leaves a half-applied set; `start` records failures instead of throwing so it usually completes | state which of "all or best effort" it is and test it |
| 8 | `Lifetimes.open()` twice; `McpRuntime` double decrement | `Union.ts:41`, `Mcp.ts:115,124` | leak of the first stack; negative refcount (finding 3) | state enum |
| 9 | `registerRuntime`: `ctx.effect(() => () => void runtime.aclose?.())` | `plugin-tools/src/Runtime.ts:54` | disposal does not await the close, while the Reloader waits "until every listener has been undone" (`Reloader.ts:302-311`); the MCP session can outlive the unmount | return the promise from the effect if Cordis awaits it (not verified: Cordis not installed here) |
| 10 | `plugin-trace` archive: `appendFileSync` in a `provenance/recorded` listener | `plugin-trace/src/Archive.ts:110-113` | a full disk throws inside the emitter of every call | catch and count a `failed` counter |
| 11 | ingest claim vs retry | `SessionFileIngest.ts:163-236`, `Files.ts:99-155` | handled well: lease, `lockIngest` re-read, `claimedBy === lease.by` check, `releaseIngest` in `finally` | keep; add the transition table test |
| 12 | `ingestFileNow` vs the job on the same file | `SessionFileIngest.ts:318-331` | guarded by row lock plus `waiting || lapsed`; a file `ready` is never rewritten, but a `failed` one is also refused although `Failed` may be retried by hand | decide and encode |
| 13 | Unit of work after a busy error | `Unit.ts:106-137` | `abandon()` rolls back and starts a fresh snapshot: correct, and documented | keep |
| 14 | `commands` per-file `told` never pruned; `read()` lists paths twice (read, then `commandPaths` again, `Directory.ts:157-174`) | `plugin-commands/src/Directory.ts` | a file created between the two lists is "seen" but not read: it is neither good nor refused until the next event | read once |
| 15 | skills / models: bad edit swallowed by `catch { return; }` | `plugin-skills/src/Directory.ts:119-121`, `plugin-models/src/Files.ts:29-32` | the last good set keeps serving (right) but nothing is said, unlike commands (`commands/refused`) and prompts (`refuse`) | emit one refusal event, same as the other two |
| 16 | `storage.close()` as an effect | `plugin-storage/src/Storage.ts:54` | registered before `createSchema`, so a failed schema closes the store (good) | keep |

## 5. Good examples to copy

| What | Where |
|---|---|
| Closed enum as `as const` plus union type, with the states documented in one comment | `sessions/src/records/File.ts:19-27` |
| Discriminated result type for one step, with the deterministic and retryable failures separated | `SessionFileIngest.ts:76-81`, `:101-135` |
| Claim with a lease, re-read under lock, only-if-still-ours write, claims released in `finally` | `SessionFileIngest.ts:163-246` |
| Single-settle latch around a Worker (`done`, `finish`) with terminate and timer cleanup | `sessions/src/files/Extractor.ts:215-246` |
| Exhaustive `switch` with no `default`, relying on the return type | `harnesses/.../codecs/Anthropic.ts:392-410`, `plugin-seams/src/Files.ts:112`, `storage/.../Turns.ts:343` |
| `ReloadStatus` with one comment per state, and the "never half-applied" rule | `Reloader.ts:10-30`, `:81-88` |
| `Registry.register` returns an idempotent remover tied to the owner's effect | `Registry.ts:49-72` |
| Serialised unit statements (`exclusive`) and `abandon()` after SQLITE_BUSY | `storage/.../Unit.ts:63-70,106-137` |
| Pure assembler with "the first error spends it" | `Streaming.ts:131-160` (the idea; the representation is the issue) |
| `AiErrorCode` / `FileExtractionCode` / `FileIngestError` as the one home of wire strings | `core/src/ErrorCodes.ts`, `sessions/src/files/Extractor.ts:65-72`, `File.ts:30-40` |

## 6. Prioritised refactor list

| P | Item | Severity | Effort | Helper / convention | Table-driven test that pins it |
|---|---|---|---|---|---|
| 1 | Kernel `PluginRecord` with phases, one transition function, per-id serial queue, `Disposed` phase | bug risk now | M-L | `serial(id, work)`; `PluginPhase` `as const` | rows `(phase, event) -> phase` in `tests/kernel/`: mount/unmount/replace/reload/dispose from every phase; race cases (unmount during import, replace twice) with a gated fake loader |
| 2 | `McpRuntime` connection enum with refcount inside the state; `Lifetimes` guard | bug risk now | S | `Conn` union | open, open, aclose, aclose; aclose during open; open failing; assert refcount never < 0 |
| 3 | `snapshot()` status from the record, not derived; drop `FIBER_STATES` for a typed `switch` | bug risk now | S (after 1) | `assertNever` | Lost state reported (force a failing remount); enabled row never `disabled` |
| 4 | Stream failure codes into `AiErrorCode`; assembler `phase`; `streamWithRetry` `attempts < 1` | maintainability | S-M | `AiErrorCode.StreamOutOfOrder` etc. | table of (phase, delta kind) -> ok / code; retry: (attempts, started, retryable) -> yield sequence |
| 5 | Ingest transition function beside `FileIngestState`; `switch (result.kind)`; `ingestFileNow` uses the same predicate | maintainability | M | `ingestTransition(file, event)` in `records/File.ts` | table `(state, event) -> patch`; invariant check "extracting implies claimedBy and claimedUntil" over every row of the table |
| 6 | `LastGoodSet` helper for directories (commands, skills, models, prompts): read all, validate each, keep last good per key, emit one `refused` event, prune `told` | maintainability | M | `@agent-harness/kernel` `lastGood(ctx, { read, parse, register })` | table: (previous, edit) -> (served, refused) for good->bad, bad->good, bad->bad same message, deleted |
| 7 | Silent-drop branches (ollama `messageOf`, bedrock `deltasFromEvent`, `stopReason`) get an explicit `Unknown` branch and a log counter | maintainability | S | `assertNever` for closed unions | one test per branch with a made-up kind |
| 8 | `PluginStatus`, `ReloadStatus`, `via`, `stage` as `as const` objects | maintainability | S | `X = {...} as const; type X = ...` | covered by 1 |
| 9 | One `assertNever`: `apps/agent-harness-app/src/lib/Never.ts` re-exports from `@agent-harness/core` (or imports it) | maintainability | S | delete the copy | `DuplicationGuard` already scans shared helpers: add `assertNever` |
| 10 | Auth `runtime` null: either throw or queue audits until `connect`; `launchConfigured` as an enum | maintainability | S | | table (connected?, event) -> delivered/queued |
| 11 | `MikroStorage` closed state; `MikroUnit.rollback` leaves `active` true when the rollback throws without a replacement | bug risk (low) | S | | unit: failing rollback then `open` stays true |

Naming convention for the enums: `export const X = { A: "a", ... } as const; export type X = (typeof X)[keyof typeof X];` (as `FileIngestState`), wire spellings snake_case per `AGENTS.md`.

### Opt-in guard idea

Two cheap rules in `tests/guards` (ratchet, list may only shrink):

1. **Boolean cluster**: a `class`, `interface` or `type` with 3 or more boolean fields, or 2 or more whose names are lifecycle words (`started|closed|disposed|done|ready|failed|watching|stopped|running|opened|active|settled|aborted|cancel*|awaiting|owned`).
2. **Switch without a never-default**: a `switch` over a member access ending in `.kind|.type|.status|.state|.phase` with no `default:` or whose `default:` lacks `never`/`assertNever`.

Measured by running the counting script (below):

| Rule | Flagged (repo) | Hand-checked | False positives |
|---|---|---|---|
| 1a: 3 or more boolean fields | 19 blocks | 4 are lifecycle clusters (`SessionJournal`, `Host`, `TraceWriter`, `AiCall`); the other 15 are option/capability bags (`StorageCapabilities`, `TextOutOptions`, `JournalPolicy`, ...) | about 79 % |
| 1b: 2 or more lifecycle-named booleans | 8 blocks (2 in the reviewed area) | 7 real; `AiEnding {failed, canceled}` is an outcome record | about 12 %, but recall is low: it misses `let` flags (`done`, `started`, `closed` in closures: 4 seen), the kernel's single `watching`, and nullable-field machines (E, G, J above) |
| 2: switch without never-default | 38 of 60 (13 no default + 25 other default) | in the reviewed area 5 flagged: `Content.ts:29` and `Xlsx.ts:49` (open-world wire data, default is right), `Converse.ts:238` (default returns an error), `seams/Files.ts:112` and `Turns.ts:343` (exhaustive through the return type) | about 80 % in the area (0 to 1 of 5 worth changing); repo-wide not hand-checked |

Conclusion: rule 1b is usable as is (low noise); rule 1a needs the lifecycle-name filter; rule 2 as a text scan is too noisy, so prefer `@typescript-eslint/switch-exhaustiveness-check` with `considerDefaultExhaustiveForUnions: false` on the closed unions, or the ratchet only for `switch` over `AiContent`, `AiDelta`, `FileIngestState`, `PluginStatus`. Nullable-field machines have no cheap detector; the review checklist (a class with 3 or more `X | null` fields that are set in sequence) is the practical one.

## 7. Honest limits

- Read in full: `kernel/src/Boot.ts`, `reload/Reloader.ts`, `Watch.ts`, `Live.ts`, `Registry.ts`, `Config.ts`; `storage/src/Storage.ts`, `LazyUnit.ts`, `orm/mikro/Unit.ts`, `UnitOfWork.ts`, `Storage.ts` (most), `Begin.ts` (first 80 lines); `storage-mikro-libsql/src/Driver.ts` (second half), `storage-mikro-postgres/src/Storage.ts`; `plugin-commands/src/Directory.ts`, `plugin-skills/src/Directory.ts`, `plugin-trace/src/Archive.ts`, `plugin-tools/src/Runtime.ts`, `plugin-providers/src/Serve.ts`, `plugin-auth/src/Auth.ts` and `Lockout.ts`; `sessions/src/files/Extractor.ts`, `ExtractWorker.ts`, `records/File.ts`, `repositories/Files.ts`, `services/SessionFileIngest.ts`; `core/src/bindings/Retry.ts`, `bedrock/Converse.ts` (second half), `bedrock/Stream.ts`, the stream half of `bedrock/Binding.ts`, `generation/Streaming.ts`; `agent/src/tools/Mcp.ts` (lifetime part), `Lifetime.ts`, `Union.ts` (top), `Execution.ts` (batch).
- Read in part or by grep only: `kernel/src/Entries.ts`, `Provenance.ts`, `Services.ts`, `reload/Bundle.ts`, `Sweep.ts`; `orm/mikro/repositories/Files.ts` (SQL lines only); `plugin-models`, `plugin-prompts` (the watch part), `plugin-harnesses`, `harnesses/src/bindings/ClaudeCode.ts` and `Codex.ts` (per-turn mutable fields on `CodexBinding`: `thread`, `counter`, `message`, `shown`, `turns`, `Codex.ts:128-133`; whether one instance serves concurrent turns was not checked), `plugin-secrets` (only `Redactor`), `plugin-extractors` (only the `switch`/chain hits), `plugin-seams`, `plugin-agent`, `plugin-clock`, `agent/src/tools/Workspaces.ts`, `Local.ts` (skipped on purpose), `Hosted.ts`, `Transports.ts`.
- Not read: the BDD features and unit tests (so "no test pins this" is an inference from grep, not a check), `ollama/Binding.ts`, `bedrock/Embeddings.ts`, `sqlite` and `libsql` `Storage.ts` wrappers, the sessions services outside file ingest.
- Not run: nothing was executed except the counting script; `bun install` was not done, so Cordis' source was not read. Claims about Cordis (the fiber state numbers behind `FIBER_STATES`, whether `ctx.effect` awaits a returned promise, `_error` being private) are inferred from how this repo uses it.
- The race findings (1 to 3, 5, 8, 14) come from reading the code paths, not from a reproduction; each names the lines so a gated-fake test can confirm it.
- The count script's regexes are text based: it counts boolean fields written as `name: boolean` or `name = false` at the top level of a `class`/`interface`/`type {` block, `switch (...) {` blocks with a `default:` check by text, and `if (... === "x") ... else if (... === "y")` chains within 400 characters. It misses `let` flags, nullable-field machines, object-literal state and unions that are not written as `{`-blocks.

Script: `count.ts` in the session scratchpad (area mode: `kernel`, `storage*`, `plugin-*`, `core/src/bindings`, `agent/src/tools`, `sessions/src/files`; all mode: every `packages/**/*.ts`, excluding `node_modules`). Raw output was in `/tmp/ah/rev-kernel-area.log` and `/tmp/ah/rev-kernel-all.log` (`C:\Users\U005345\AppData\Local\Temp\ah`).

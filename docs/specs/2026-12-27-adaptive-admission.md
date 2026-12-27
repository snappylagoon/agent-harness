Status: First implementation and repository ramp complete. Desktop acceptance remains open. See the follow-up for current limits.

# Agent admission, Git and database contention

## Findings on 2026-12-27

Commit `11933d05f` on December 17 deliberately limited parallel work to protect API responsiveness. I found no calibration establishing three as optimal or evidence tying that choice exclusively to Git. Later changes added stress overrides (`28eb00659`), tree and start limits (`6b15bee6d`), child staggering after synchronous initialization stalls (`700deb824`), admission telemetry (`15ee057bc`) and assignment compatibility (`49e9a501d`). [Earlier approval investigation](2026-12-26-nine-subagent-approvals.md).

The local host log sample on December 27 from 15:11 to 15:53 UTC had one subagent grant at limit three and 23 detached start grants at limit eight. It cannot establish nine concurrent agents. Among 552 Git queue records, a config read waited 18,701 ms. A turn.execute lease lasted 5,998 ms with 16 ms recorded SQL time. A competing turns.claim waited 5,867 ms. Loop lag reached 6,808 ms during turn changes. Timer delays inflate queue times. The remaining lease duration needs attribution to work inside the unit and event-loop stalls. These records do not establish that Git held that lease.

## Ownership and transitions at the first checkpoint

| Resource | Admission and release | Scope and protections |
|---|---|---|
| Catalog assignment | Reserve tree before creation, create pending child, wait FIFO for chat slot, pace launch, execute turn, release in finally. Stop while pending cancels the wait. | Chat default follows tree size instead of three. Explicit session settings precede process override. The additional job allowance of 20 applies alongside the earlier tree check. |
| Tree | Pending and executing children count until release. Full rejects before child creation. | 16 live by default per root. Separate depth protection remains. Nested work can exhaust tree capacity and receive a refusal. |
| Boot | Detached turns acquire one of eight process starts. Child turns call executeTurn directly. | A separate cancellable process queue spaces actual child starts by 40 ms even after a stalled timer. Releases before running the turn. |
| Model | Wait for provider then shared slot, recheck cooldown, generate or drain stream, release both in finally. | Process ceiling 16. Prefix window starts at four, grows by one per healthy 100 ms of demand, halves after two consecutive samples over 50 ms late or a throttle. One second recovery. Retry notifications pause new work for the retry delay. |
| Git | Schedule by class and priority, retain through process drain. | Process budgets general 4, network 3, checkout 2, forge 4, one extra interactive place per class. Background queue cap 32 and 15 s aging. Snapshot lane remains serialized. |
| Storage | Wait for connection lock, grant lease, commit or roll back, release. | Serialized driver path yields to timers between contended grants after 12 ms and rechecks cancellation. Transaction and event publication ownership unchanged. |

Chat and tree places cover model waits, tools, Git, database, approvals, retries and child waits inside the turn. A detached job that outlives the turn has its own lifecycle. Model places cover internal provider retry sleeps. Multiple parents multiply tree and chat capacity while sharing process resources. Chat slots therefore still count waiting work when manually constrained. No durable overflow queue exists yet.

The host now shares concurrent Git note inspections for the same path within an agent source. The two-second deadline covers queueing and execution of the batch. Expiration aborts work and permits marker fallback. Later reads refresh. Identity uses background config reads with queue timeouts. Read deduplication distinguishes queue deadlines. Existing Git write coordination is unchanged.

## Measurements

Before production edits, real session code with scripted 1,200 ms calls, no repository and isolated libSQL fixtures produced these results. The adaptive rows follow the first implementation. Timing starts after fixture creation. Peak counts entries into the mock child generator overlapping in time. Delay measures excess time on a 10 ms interval, so short runs have sparse samples.

| Mode | Parents x children | Peak | Elapsed ms | Timer p95 ms | Max ms |
|---|---|---:|---:|---:|---:|
| Original | 1 x 9 | 3 | 6033 | 123 | 588 |
| Original | 2 x 9 | 4 | 7780 | 103 | 741 |
| Fixed 16 | 1 x 9 | 9 | 3455 | 504 | 516 |
| Fixed 16 | 2 x 9 | 16 | 5582 | 1192 | 1192 |
| Adaptive | 1 x 9 | 4 | 5232 | 123 | 571 |
| Adaptive | 2 x 9 | 11 | 7790 | 101 | 1090 |

A matched rerun with 3,500 ms mock calls used the current pacing and database code in all modes. Each parent has its own fixture. All jobs succeeded with one generator entry per expected child in aggregate.

| Mode | Parents x children | Peak | First ms | Elapsed ms | Timer p95 ms | Max ms |
|---|---|---:|---:|---:|---:|---:|
| Legacy | 1 x 9 | 3 | 966 | 12630 | 6 | 554 |
| Legacy | 2 x 9 | 4 | 1577 | 19896 | 8 | 865 |
| Fixed 16 | 1 x 9 | 9 | 1240 | 6674 | 69 | 667 |
| Fixed 16 | 2 x 9 | 16 | 1676 | 9508 | 90 | 1023 |
| Adaptive | 1 x 9 | 9 | 1243 | 8018 | 58 | 714 |
| Adaptive | 2 x 9 | 16 | 1549 | 9861 | 98 | 883 |

Nine calls overlap with sufficient work. The two-parent adaptive run roughly halved elapsed time relative to legacy and missed the 50 ms target. Its p95 was worse than fixed in this run. Single runs vary with host load and timer sampling. This is insufficient evidence of desktop responsiveness. The repository-free baseline also demonstrates stalls can arise independently of Git.

### Scheduling primitives

[Raw matrix](reports/2026-12-27-admission.jsonl) and [reproduction commands](../STRESS.md). Each cell below shows elapsed ms for multiple parents with up to nine jobs per parent. Tests combine two simulated providers at 15 and 30 ms, 4 ms simulated reads through the Git scheduler, a shared connection lease and in-memory SQLite inserts. Each one-parent run accepted min(requested,16) and refused the remainder. The multi-parent runs accepted all. The benchmark checks unique job IDs, parent ownership, accounting and empty queues after drain.

| Jobs | Parents | Legacy | Fixed 16 | Adaptive |
|---:|---:|---:|---:|---:|
| 1 | 2 | 35.5 | 37.7 | 36.8 |
| 3 | 2 | 37.1 | 37.5 | 35.5 |
| 9 | 2 | 73.7 | 41.6 | 66.7 |
| 16 | 2 | 119.2 | 42.7 | 66.8 |
| 32 | 4 | 198 | 68.6 | 130.7 |
| 64 | 8 | 399.9 | 115.3 | 232.3 |
| 100 | 12 | 622 | 166.4 | 323.1 |
| 256 | 29 | 1523.6 | 399.8 | 627.1 |

At 256 jobs peak Git queue depth was 0, 9 and 5 respectively. Cancellation of 256 jobs across 32 parents drained in 23.9, 23 and 24.7 ms respectively, including completion of already active mock sleeps. The five control reads per row are timer and lease probes only. RSS is a process snapshot. Neither retained memory nor approval latency can be inferred.

## Migration and remaining work at the first checkpoint

No schema changes. Existing maxRunningSubagents and maxRunningDelegates settings remain effective. An unset cap follows the live tree setting, including higher operator overrides. Use raiseHostLimits({runningSubagents: 3, modelStreams: 4}) at startup to recover prior fixed admission, supplying any custom tree and start limits too. Reset with no arguments. A manual stream override bypasses adaptive windows. Higher concurrency may increase provider spend and pressure on tools. Existing budgets and permission checks still apply.

1. Trace turn.execute by phase and measure host event delivery, commit and SQL separately on shared libSQL and PostgreSQL. Move verified external waits outside leases with state revalidation and rollback tests. Replay the two-parent workload with real approval, stop, navigation and graceful exit. Require approval p95 below 500 ms and loop delay p95 below 50 ms over repeated cold and warm runs.
2. Exercise real Git reads and writes across one repository, independent repositories and linked worktrees. Key conflicting writes by common Git directory and worktree resource where needed. Compare foreground latency, starvation, cancellation and lock failures before changing budgets.
3. Resolve provider and account from routing metadata. Today unqualified models share a pool and one prefix can occupy the global ceiling. Add fair scheduling across parents, project and tenant, retry admission per attempt, RPM and token budgets, local model memory limits and provider-specific 429 tests.
4. Persist overflow before increasing tree capacity. Model queued, claimed, waiting, canceled and completed transitions transactionally with idempotent claims, recovery after crashes and nested dependency tests. Keep recursion and budget controls. Distinguish resource waits from job status in the UI.
5. Repeat the matrix with nested sessions, mixed workloads, real cancellation storms and shutdown, measuring duplicates, isolation, memory after drain and CPU. Profile startup, diff processing, serialization, indexing and plugins before choosing workers. Include startup cost, transfer bytes and resident memory in worker comparisons.

## Follow-up on 2026-12-27. Shared database and Git writes

The [repository ramp](../STRESS.md#repository-and-database-doubling-test) runs one parent and real background child sessions in a worker. It uses a fresh libSQL file and a temporary checkout for each size. The test scripts model responses and calls the assignment tool once per child. The grouped agent_start interface still accepts ten entries per call. The same 16-stream process ceiling applies to all waves. The barrier measures overlapping live tool invocations. File edits use distinct paths in a shared working tree. Git stages and reads the actual index, including staging removals. Each child holds its own transaction context on the shared store.

| Observation | Change |
|---|---|
| Two Git adds failed creating index.lock at four children | One writer per canonical common Git directory across command classes. |
| A Windows index read failed with permission denied during replacement at 64 | Shared reads drain before a write, and no new read overlaps a writer. Concurrent resolution of the same directory shares one lookup. |
| One child with an independent database unit could time out waiting for the parent's open lease | Finish parent reads before child creation. Use the child unit for the inherited project. Provide a child-specific unit factory even when the general-purpose concurrent unit option is disabled. |
| Counting running jobs loaded full records with a 200-row limit | Count in SQL by parent session, state and optional child identity. The UI list can keep its own page limit. |
| At 128, the scripted model could answer after an incomplete tool call | Assert each edit, total tool completions and generator call count. The probe allows 240 seconds including the synchronized wait. Production deadlines are unchanged. |
| At 1,024, an interactive status hit the five-second queue deadline behind aged writes | Let each waiting noninteractive writer yield once to a foreground read. The writer regains precedence after that pass. |

The initial passing ramp used temporary tree overrides at each power of two. This table combines individual runs, with additional checks added at the larger steps. At 256 and 512 the host warning log showed no lease wait of 500 ms or longer. The maximum logged Git queue waits were 13,940 and 26,082 ms respectively. The 512 run also reopened storage to verify unique child IDs and delivery records. These measurements preceded the final interactive status rule.

| Children | Completed | All reached tool, ms | Total ms | Timer p95 ms | RSS MiB |
|---:|---:|---:|---:|---:|---:|
| 1 | 1 | 1650 | 2635 | 177 | 225 |
| 2 | 2 | 2115 | 3627 | 91 | 230 |
| 4 | 4 | 2104 | 4374 | 116 | 238 |
| 8 | 8 | 2975 | 6262 | 82 | 247 |
| 16 | 16 | 4155 | 10541 | 108 | 268 |
| 32 | 32 | 6289 | 18028 | 83 | 281 |
| 64 | 64 | 10613 | 32755 | 81 | 310 |
| 128 | 128 | 17162 | 53106 | 45 | 316 |
| 256 | 256 | 17252 | 65897 | 38 | 362 |
| 512 | 512 | 29430 | 116819 | 30 | 373 |

At 1,024 children the retry passed in 245,371 ms with all tools entered by 51,749 ms. It completed 5,120 Git commands from the tools. Timer delay was 26 ms p95, job reads 19 ms p95 and the 284 interactive status calls 191 ms p95. No lease wait reached the 500 ms logging threshold. Git waits reached 61,456 ms. RSS at completion was 475 MiB. This is a stress result under the probe deadlines, with ordinary tool timeouts still a risk. Stop doubling here.

The new default is 128 live children per tree. A second ramp from one to 128 exercised the session approval service before the synchronized writes. At 128 all 128 fixture decisions completed, with decision p95 of 26 ms through commit. The wave took 32,207 ms, with 35 ms timer delay, 5 ms job reads and 389 ms interactive Git p95. The slowest Git queue wait was 7,120 ms. These are service timings under a fixed test clock. The desktop, provider networks, arbitrary shell Git commands, separate host processes, competing edits to identical files and PostgreSQL remain outside this probe. Explicit chat and tree limits still win. The tree limit still refuses overflow.

## Live DeepSeek and WebView2 follow-up

The Windows test used a standalone WebView2 control, a production web build, a loopback Agent Harness API and one local Git repository in an isolated Todo Lab project. The managed Tauri shell and its native audio backend were outside this test. Each wave was sent through the composer. The lead used a deterministic binding to submit groups of eight via `agent_start`. Each child made a paid OpenRouter tool call to `deepseek/deepseek-v4.1-flash-1214` with `reasoning.effort=minimal` and 512 output tokens. The adapter supplied a short synthetic task, validated the assigned path and passed the resulting content to the real file writer. Final acknowledgments were deterministic. This measures bounded single-action jobs. It cannot estimate open-ended coding costs or autonomous delegation quality.

The direct provider route was denied by account policy. Routing the same model through eligible endpoints with data collection denied worked. The pilot wrote 31 files, but seven result deliveries collided on the session request sequence and two completed child turns retained running jobs. On serialized storage the job host fell back to the same parent unit for concurrent completions. The rerun gave background finish, delivery and notes their own units. Each logical job was checked for a distinct child, terminal state and recorded delivery.

| Wave | Jobs succeeded and delivery recorded | First job start to last finish, seconds |
|---:|---:|---:|
| 1 | 1 | 2.4 |
| 2 | 2 | 2.9 |
| 4 | 4 | 3.2 |
| 8 | 8 | 4.6 |
| 16 | 16 | 10.0 |
| 32 | 32 | 27.8 |
| 64 | 64 | 50.9 |
| 128 | 128 | 120.1 |

The first seven waves shared a parent. Its database still contained 45 queued requests on shutdown. A separate parent and fresh libSQL database used the same repository for the 128 wave. Peak overlapping job intervals reached 26 and peak in-flight provider calls reached eight. All 128 files had distinct, nonempty contents. The 16 launch calls and 128 writes succeeded. Both SQLite integrity checks and Git fsck passed. The final wave reported $0.006475 in model charges, and all trials combined reported $0.014848 including one length retry.

The last child finishing did not imply the parent was idle. At one observation 117 requests were queued. All 128 requests eventually applied and all 256 turns reached final answer in 311.7 seconds from first turn start to last turn end. Queued result steers carry origin metadata and are excluded from normal queue coalescing. The follow-up queue change batches compatible reports by estimated input tokens. An isolated scripted parent with a mocked 64,000-token window drained 128 short reports in one turn with 128 distinct applied request receipts. This verifies queue delivery only. The live provider timing above predates the change.

During the 64 wave a child navigation hit the workspace lookup deadline. The earlier isolated window was closed by the runner. No Windows crash record established an audio crash. Before the UI change the menu mounted the entire group and automatic sounds could initiate overlapping playback. In a separate muted WebView2 attached to the 128 database the paged menu mounted eight rows, took 240 ms to two animation frames during report processing and 50 ms when idle. These are individual samples. Paging reached rows 9 to 16. Opening the idle menu issued zero branch or transcript requests during the measurement. The sound burst guard was verified with simulated playback. Native audio and heavy-load navigation still need separate acceptance.

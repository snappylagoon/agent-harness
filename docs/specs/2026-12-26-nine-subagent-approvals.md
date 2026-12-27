Status: Investigated 2026-12-26. Proposed implementation and acceptance targets.

## 1. Problem summary

- Scope — responsive desktop during concurrent assignments, correct Full access decisions, actionable approvals with a cold transcript.
- Evidence — desktop `logs/host.log`, PID 34588, 23:52:28–23:55:39 UTC, read-only `agent.db`, parent `fab4d7ea-87f6-4f88-9cdc-8e67f55eb6c0`, turn prefix `664bef`. Source reviewed at `b1008e83d`. Running binary revision unverified.

| Observation | Evidence | Interpretation |
|---|---|---|
| Nine shown working | Three slot grants by 23:52:29, limit three. Six pending turns with null start times at inspection | Launch status hides queueing |
| Overlapping history reads | 23:53:55.102, six parent turn-changes GETs in flight, oldest 84.459 s. Twelve slow turn-change responses host-wide, maximum 92.371 s | History refreshes overlap across the approval window |
| Git congestion | 657 queue records, 573 labeled `-c`, peak queued 118, maximum wait 51.817 s. Queue depth already 112 at 23:51:20 | Load predates this wave. Git logs lack per-request attribution |
| Historical cost | Parent checkpoint refs at inspection across three repos, 112/106/0 total and 53/51/0 bases | 114 completed pairs × two diffs = 228 potential diff subprocesses per uncached full read, plus ref listings |
| Other latency | 14 slow subagent reads up to 1.196 s. Peak loop lag 1.607 s. Four app long tasks up to 798 ms. One logged lease wait of 798 ms | Profile CPU and rendering separately. Git queueing alone cannot explain all lag |
| Expired Bash approval | Child `a5ff295a`, mode `bypass_permissions`, ask record `b8e8e535`. Created 23:52:57.732, notification marked delivered 23:52:57.778, deadline 23:54:27.732, expired 23:54:28.373 | No stored answer. Unknown whether a click occurred, a request reached the host, or the prompt rendered in time |

## 2. Current flow graph

```text
agent_start → child session + pending turn → per-parent slot → running
            ↳ pending and running → working badge
TurnChip / ChangesPane → useTurnChanges → SDK list → turnChangesList
  → authorize → wait for global refWork → list refs per repo
  → Promise.all over historical pairs → two Git diffs per pair → shared queue
find . -not -path './.git/*' -not -path './node_modules/*' -type f -exec wc -c {} +
  → -exec disables find pattern handling → .git treated as path
  → secret guard can force Ask despite Full access → EscalatingApprover → pending row
  → answer wins conditional close OR expiration/cancellation wins
approvals.waiting → waiting turns → NeedsYou → openBlocked → chat → last presented turn → answer
approvals.inbox → persisted escalations → ClaimLabel
```

- Source — `SessionSubAgents.ts:406`, `AssignmentState.ts:67`, `useTurnChanges.ts:27`, `TurnChanges.ts:36–63`, `TurnCheckpoints.ts:104–110`, `Checkpoints.ts:122–127`.
- Source — `ShellRisk.ts:81`, `BuiltinHooks.ts:199`, `Approval.ts:124–146`, `SessionApprovals.ts:150–218`, `SessionWaiting.ts:107`, `useAttention.ts:29–55`, `ChatScreen.tsx:513–536`.
- Unknown — exact forcing hook, duplicate refresh initiators and time spent before HTTP dispatch. Correlate with R1.

## 3. Expected behaviour and flow graph

```text
R2 authorized history read → shared per-session refresh → bounded missing pair stats → versioned result
   invalidation during refresh → one trailing refresh → latest result
R3 command → parse find predicates and actions separately → apply permission policy
R4 pending → visible actionable card → submitting → answered / expired / canceled
   transport failure → reconcile by identity → retry only while pending
R5 pending → queued → slot granted → running → waiting / terminal
```

| ID | Rule | Proposed acceptance check |
|---|---|---|
| R1 | Correlate UI, API and worker timings by request and approval IDs | Every simulated click traceable to settlement or a specific failure stage, without command bodies |
| R2 | Bound history work independently of concurrent readers | Six same-version reads share one computation. Warm unchanged pairs run zero diffs. Git queue wait p95 below 500 ms |
| R3 | Treat patterns as data even alongside actions | Exact incident command under inherited Full access creates zero asks. Actual sensitive operands still reach the guard. Read-only and deny rules continue to apply |
| R4 | Answer from Needs You while history and transcript reads are stalled | Commit-to-card p95 under 1 s, click-to-ack p95 under 500 ms, zero lost valid answers under load |
| R5 | Distinguish queued from executing children | Three running and six queued on initial admission. Canceled queued child never starts |

## 4. Key changes

| Owner | Rule and responsibility | Proof |
|---|---|---|
| App request timing, host request logs, Git runner | R1 instrument enqueue, dispatch, handler, Git wait, render, click and commit | Timeline for a failed and successful ask |
| Host TurnChanges and TurnCheckpoints, plugin-projects Checkpoints | R2 authorize each caller first, scope barriers by session and conflicting repo work, coalesce reads, cap outstanding diffs, cache successful stats by tenant/repo and immutable commit pair | Concurrent sessions, stale results, failed subprocess, ref replacement, undo and deletion |
| App useTurnChanges and VisibleInvalidate | R2 coalesce refreshes, propagate supported cancellation, keep last successful data during refresh | Mounted chips, reconnect, burst of child events, changed parent refs |
| Agent ShellRisk and host BuiltinHooks | R3 consume predicate operands separately from exec arguments, redirects and output paths | Table of quoted filters, nested actions, credential paths, ambiguous syntax and risky flags |
| App NeedsYou, Approvals and SessionApprovals | R4 reuse shared approval controls, combine authorized inbox and waiting data, preserve source and raised session identity, show deadline and reconcile after reconnect | Duplicate ask IDs across siblings, double click, lost acknowledgment, expiry race, no chat mounted |
| SessionSubAgents and app subagent rows | R5 derive queued status from existing turn state and timestamps, check canceled slot acquisition before execution | Abort before and after slot grant, release exactly once |

## 5. Implementation steps

- [ ] R1 — capture before/after runs with the same desktop build configuration, repository history and fixture load. Record browser connection wait separately from server time.
- [ ] R3 — add the exact compound command regression first. Keep action risk classification independent of secret-path parsing.
- [ ] R2 — remove repeated historical diffs and broad waits. Retain ordering for checkpoint writes and undo. Evict failed computations and bound cache size.
- [ ] R4 — render and submit directly from the attention surface using existing APIs and transactional events. Reconcile stale and duplicate responses against the authoritative row.
- [ ] R5 — expose queue state and handle cancellation at slot admission.
- [ ] Integration — extend the mock desktop scenario with three linked fixture repos, roughly 60 completed turns, one parent × nine and two parents × seven. Repeat cold and warm runs with a real approval click, a deliberate expiry and reconnect. Verify child counts, card visibility, acknowledgment, execution count and queue metrics.
- [ ] Limitations — current mock questions and frame probes do not prove approval interaction. Profile remaining long tasks and subagent reads after R2. Run scoped regressions during implementation and the applicable golden steps before merge.

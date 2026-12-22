# Council as a plain parent session with child sessions: plan

Status: Built on the branch feature/council-parent-session (steps c0 to c6 built; c7 is the docs and cleanup step, 2026-12-22). Deviations: the join record keeps `wrapUpSeconds` as a deadline that asks members to write up instead of stopping them; old stored runs and rosters are read-compatible and are not rewritten (legacy `mode` and `state` readers stay on purpose). Not verified live with real models: concurrent writes in member worktrees, approval fan-in with many members, native harness members (they cannot be restricted by `readOnly`), and cost. How it works now: [Council](../COUNCIL.md). Steps c0 to c7. Decisions below were made by the owner on 2026-12-22 (follow the recommendations; members are as capable as the Assistant agent, read-only is a flag).

## Goal

A council is a regular chat session. Its lead agent is the chair. Its members are ordinary child sessions of that session, run by the same child-session path as sub-agents. The only council-specific code is a small fan-out and join step on the turn.

A member is as generic as the Assistant agent: it has the Assistant's tools, skills and permissions, and it can change files. A council that must not change anything sets one flag: `readOnly`.

## Today (what is wrong)

- Two modes: Conversation (the council session turn is the chair, `councilTurnWorkflow` in `packages/host/src/CouncilTurns.ts`) and Background (`/council` in a chat: the chair runs in a child session that starts the members). About 16 sites branch on `CouncilRunMode`; `isCouncilConversation` appears in about 10 files.
- Members are limited to read tools: `memberTools` in `packages/plugin-council/src/Config.ts` gives `COUNCIL_READ_TOOLS` (file read, glob, grep) and `CouncilDelegate` offers only that runtime with `permissions: {}` and no approver.
- A second settle path (`CouncilRunner`, `stepRun`) beside the child-session turn state. This is why recent bugs came in pairs: compaction separators missing on members, failed members stuck, the tab icon, the roster used by regenerate.

## Decisions

1. `/council` in an existing chat opens a new council session. The Background mode is removed.
2. The chair is never a separate child session. It is the lead agent of the council session.
3. Members are generic by default (the Assistant agent's tools, skills, permissions). The flag `readOnly` (per council, optionally per member) restricts a member to the read tools (file read, glob, grep, `skills`, `issue_read`).
4. A writable member inherits the council session's permission layer. Approvals a member needs are sent to the council session's approval path, as sub-agent approvals are. A member never gets a silent grant (today `approver: null`).
5. Writable members in a git workspace each get their own worktree (`<parent>/<project>-worktrees/<slug>`, the worktree convention). Without git, or with `isolation: "shared"`, they share the workspace and the council shows a warning. The chair sees each member's changed files in the report. Merging member changes is the chair's job, as a normal tool call; the council never merges on its own.
6. `wrapUpSeconds` (built, commit `e86f5316`) stays as the join deadline.

## Target model

Session kinds: one `council` kind is only a label on a regular chat session. It selects the roster and the join step.

Join record (session scope, plugin data), replacing the run record:

| Field | Meaning |
|---|---|
| `turnId` | the chair turn this join belongs to |
| `members[]` | `{ index, sessionId, status }`, status read from the child session's own turn state |
| `minimumReplies`, `wrapUpSeconds`, `readOnly`, `isolation` | the policy, copied from the roster when the turn starts |
| `phase` | `fanning_out`, `waiting`, `handed_over`, `failed`, `canceled` |

Transitions (one pure reducer, the existing `stepRun` shrinks to this):

| From | Event | To |
|---|---|---|
| `fanning_out` | all member sessions created | `waiting` |
| `waiting` | quorum met and no member working | `handed_over` |
| `waiting` | all settled, quorum missed | `failed` (replies kept) |
| `waiting` | member child turn restarts (regenerate) | `waiting` (member working again) |
| `waiting`, `fanning_out` | chat turn canceled | `canceled` (members stopped) |
| `waiting` | `wrapUpSeconds` passed | `waiting` (members told to write up, not stopped) |

Status comes from child session state, so there is one source of truth. Stale events (a member of an older join) are ignored by `turnId`.

## Steps

- **c0. Spec and baseline.** This file. Pin the behaviour with the existing golden tests (`tests/golden/host/Council.golden.test.ts`, `tests/host/CouncilDelegate.test.ts`, `tests/host/CouncilMemberReopen.test.ts`, `tests/app/CouncilUi.test.tsx`). They are the contract for c1 to c6.
- **c1. Generic members.** Remove the read-only default: a member runs through the sub-agent runner with the Assistant agent's full toolset. Add `readOnly` to the roster and preset schemas (default false). Route member approvals to the council session. Test: a writable member changes a file; a `readOnly` member cannot (table over both flags and both member kinds).
- **c2. Isolation.** Per-member worktree for writable members in a git workspace; the report lists changed files; the shared-workspace warning. Test: two writable members edit the same file in two worktrees without conflict.
- **c3. One mode.** `/council` and the New session menu create a council session. Delete Background mode, the chair child session, `DeliveryState` values only it used, and the `CouncilRunMode` branches. Keep old stored runs readable (read-only migration in the reader, no rewrite).
- **c4. Join on child state.** Replace the run record and `CouncilRunner` settle logic with the join record and reducer above. Reopen on regenerate, quorum and the wrap-up deadline stay as tests. The roster is read from session config (one place) at turn start.
- **c5. Journal and generic paths.** Council members use the same journal policy, compaction separators and notification context as other child sessions. No council special cases left in `JournalPolicy`.
- **c6. App.** The "Starting Council" card becomes the generic child-session group plus a join summary. Tab icon, sidebar row and notifications use the session kind label. A `readOnly` toggle in the roster UI (council and per member).
- **c7. Docs and cleanup.** Rewrite `docs/COUNCIL.md` (members can change files unless `readOnly`; worktree isolation; approvals). Remove dead tests, steps and fixtures. Run `bun run golden`, `bun run test:guards`, `bun run docs:check`.

## Risks

- **Concurrent writes.** Writable members in one workspace can overwrite each other. Mitigation: c2 (worktrees), and the warning for the shared case. Not yet measured with real models.
- **Approvals fan-in.** N members can ask at once. The council session must queue them (oldest first), as member questions are queued today.
- **Stored data.** Old runs and rosters must stay readable.
- **Native harness members.** They ignore the wrap-up deadline and have their own tool and approval rules; `readOnly` cannot restrict them. The roster UI must say so.
- **Cost.** Writable members with full tools can spend more than read-only ones; the existing budget and `wrapUpSeconds` apply.

## Not verified

- The sub-agent job-result path (`DelegateLifecycle`, `DelegateIssues`) was not read in detail; c1 and c4 start by reading it.
- No code is changed by this plan.

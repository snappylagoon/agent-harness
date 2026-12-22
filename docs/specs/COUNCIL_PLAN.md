Status: Implemented, superseded in part by the [parent-session plan](2026-12-22-council-as-parent-session-plan.md): the background path, the chair child session and read-only-only members were removed. [Council](../COUNCIL.md) documents the chair-led chat and background child-session paths. G66 covers the member barrier, session hierarchy, per-agent harness selection, chat delivery, and cancellation.

# Council plugin implementation plan

## 1. Scope

- `@agent-harness/plugin-council` owns presets, runs, member execution, and Council UI.
- `/council` opens the member and chair board above the current composer. **Send to Council** starts background work with the chat draft and selected references. The person keeps chatting and gets one attributed Council answer in the same conversation.
- A **member** is a model or agent. The **chair** combines member replies. A **preset** supplies members, roles, and the kind of answer to produce.
- First release includes model members and agents using the internal harness with a confined file-read, glob, and grep runtime.

## 2. Current flow

```text
Composer → commands.run → registered command
Background delegate → SessionDelegateRunner → SessionJobs.deliverJob
  → running turn, continuation, or queued turn → chat and agent context
```

- Composer entry and command registration. [Composer](../../apps/agent-harness-app/src/features/chat/Composer.tsx) · [Commands](../COMMANDS.md)
- Result routing and deduplication by job ID. [Jobs and sub-agent sessions](../JOBS_AND_SUBAGENT_SESSIONS.md#delivery) · [SessionJobs](../../packages/sessions/src/services/SessionJobs.ts)

## 3. Expected flow

```text
/council → edit members and chair → draft question and references → Send to Council → save run and return its ID [R1]
  → members in parallel → minimum replies check → chair [R2, R3]
  → persist answer → deliver Council message in origin chat [R4]
  → View run → member replies and child sessions [R5]
```

| ID | Rule | Observable outcome |
| --- | --- | --- |
| R1 | Share the anchored composer panel between the command picker, Council, and typed composer menu contributions. The Council panel holds the roster and chair. **Send to Council** submits the draft and explicitly selected skills and workspace references. Create a chat at confirmation on **New session**. | Opening or editing the board makes no model calls. The rest of the conversation stays private. Retrying the first submission reuses its chat and run. |
| R2 | Initialize the board from **Settings → Council**, then allow edits to up to six member columns and a separate chair card. Each card accepts a model or agent, prompt, and skills. Snapshot the roster at submission. | A one-run override leaves saved defaults intact. Every member has an inspectable child session. |
| R3 | At all members settled or at the deadline, require the minimum number of successful replies. Include dissent and member failures in the chair's brief. | Enough replies produce an answer even if some members fail. Below the minimum, show the failure and retain replies. If the chair fails, retry it with the saved replies. |
| R4 | Deliver the saved answer once, with the run ID as the deduplication key. Carry the original focus or a brief topic label, **Council** attribution, and **View run**. Use normal chat ordering and wait behind an active turn if needed. | A later chat turn can finish before the Council answer appears. The answer survives reload and is available to subsequent turns. Delivery retries create no extra message. |
| R5 | Show progress and **Stop** in chat. Open run details with member replies, status, usage, and child links. The Council run has its own cancellation scope. | Stopping the run aborts outstanding work. Stopping a chat turn leaves the run active. Late member events leave terminal runs intact. |
| R6 | Render the confirmed input with the shared tool trace. Show agent-member questions between chat turns and carry explicit replies back to the waiting member. | **Starting Council**, **Question from Council**, and **Message from Council** stay in order as the chat continues. |

| Run state | Event | Next state |
| --- | --- | --- |
| `queued` | Worker claims run | `deliberating` |
| `deliberating` | Member settles while others are active | `deliberating` |
| `deliberating` | All settle or deadline expires | `synthesizing` with enough replies, otherwise `failed` |
| `synthesizing` | Chair settles | `completed` with saved answer, otherwise `failed` |
| `failed` | Retry after chair failure | `synthesizing` with saved replies |
| Any active state | Run canceled | `canceled` |
| Any active state | Worker lost | `failed` with saved replies |

- Use one reducer with separate member states. Mark pending members timed out at the deadline and ignore stale events from earlier attempts.
- Track delivery as pending, delivered, or failed on a completed run. Retry a saved answer through the turn queue using the same deduplication key.

## 4. Owners

| Owner | Change | Proof |
| --- | --- | --- |
| Council plugin | Store presets and runs in plugin data. Keep member states and replies in the run record so one versioned write saves each transition. Retain the mounted plugin entry until a run settles. | Saved details reload and subscribers see committed updates. [Task Board lease](../../packages/plugin-task-board/src/TaskBoard.ts) |
| Host | Gate model calls and read-only child sessions with explicit capabilities. Route the Council result through the existing turn queue. | Model and delegate calls enforce caller scope and limits. Only the chair's result reaches the parent chat. [Model catalogue](../../packages/plugin-providers/src/Resolve.ts) · [SessionDelegateRunner](../../packages/sessions/src/services/SessionSubAgents.ts) |
| App | Extend the existing composer context menu and transcript. Gate run progress, details, and settings on Council availability. | The menu, progress, answer, and child links work through the normal chat entry point. [Composer context menu](../../apps/agent-harness-app/src/features/chat/ComposerContextMenu.tsx) |

## 5. Build order

- [x] **Chat slice** — Model-backed `ask` through storage, cancellation, and attributed chat delivery.
- [x] **Presets and agent slice** — Settings, `plan`, `code-plan`, and `code-review`, with role labels for the chair and visible identities in run details.
- [x] **Verification** — G66 covers command dispatch from the composer, a background run with a later chat message, quorum and retry transitions, and the confined child session runtime. [Golden tests](../GOLDEN.md)
- [x] **Documentation** — Move shipped behavior into [Council](../COUNCIL.md).
- **Recovery** — A saved answer can be sent again from its run details. Interrupted deliberations are not resumed after a host restart.
- **Later** — `council_ask` and `council_read` use the same run service. Standalone runs and multiple rounds can follow the chat release.

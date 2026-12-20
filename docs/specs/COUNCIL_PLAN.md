Status: Proposed

# Council plugin implementation plan

## 1. Scope

- `@agent-harness/plugin-council` owns presets, runs, member execution, and Council UI.
- `/council` starts background work in the current chat. The person keeps chatting and gets one attributed Council answer in the same conversation.
- A **member** is a model or agent. The **chair** combines member replies. A **preset** supplies members, roles, and the kind of answer to produce.
- First release includes model members and read-only agent members. Assumption for the agent slice is that the host can enforce the read-only tool set on the selected runtime.

## 2. Current flow

```text
Composer → useRunCommand → commands.run → registered command
Background delegate → SessionDelegateRunner → SessionJobs.deliverJob
  → running turn, continuation, or queued turn → chat and agent context
```

- Composer entry and command registration. [useRunCommand](../../apps/agent-harness-app/src/features/chat/useRunCommand.ts) · [Commands](../COMMANDS.md)
- Result routing and deduplication by job ID. [Jobs and sub-agent sessions](../JOBS_AND_SUBAGENT_SESSIONS.md#delivery) · [SessionJobs](../../packages/sessions/src/services/SessionJobs.ts)

## 3. Expected flow

```text
/council → composer context menu → Run council → save run and return its ID [R1]
  → members in parallel → minimum replies check → chair [R2, R3]
  → persist answer → deliver Council message in origin chat [R4]
  → View run → member replies and child sessions [R5]
```

| ID | Rule | Observable outcome |
| --- | --- | --- |
| R1 | Offer **Preset** and **Members** in the composer context menu. Accept an optional focus after `/council`. Capture the bounded conversation context at launch. | The menu previews the selected members. The command returns promptly, and later chat messages leave the run's brief as it was at launch. |
| R2 | **Settings → Council** edits the ordered default roster, default count, chair model, and presets. Presets can mix tool-free catalogue models and read-only catalogue agents, with role prompts, answer instructions, minimum replies, and a deadline. Use the first N members of the selected roster and snapshot the resolved settings. | A one-run override leaves saved defaults intact. The same flow supports general questions, planning, and repo review. Agent members have inspectable child sessions. |
| R3 | At all members settled or at the deadline, require the minimum number of successful replies. Include dissent and member failures in the chair's brief. | Enough replies produce an answer even if some members fail. Below the minimum, show the failure and retain replies. If the chair fails, retry it with the saved replies. |
| R4 | Deliver the saved answer once, with the run ID as the deduplication key. Carry the original focus or a brief topic label, **Council** attribution, and **View run**. Use normal chat ordering and wait behind an active turn if needed. | A later chat turn can finish before the Council answer appears. The answer survives reload and is available to subsequent turns. Delivery retries create no extra message. |
| R5 | Show progress and **Stop** in chat. Open run details with member replies, status, usage, and child links. The Council run has its own cancellation scope. | Stopping the run aborts outstanding work. Stopping a chat turn leaves the run active. Late member events leave terminal runs intact. |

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
- Track delivery separately with the existing job delivery record. Recover a saved answer pending delivery without rerunning the chair.

## 4. Owners

| Owner | Change | Proof |
| --- | --- | --- |
| Council plugin | Declare `presets`, `runs`, and `responses` in plugin data. Publish committed changes through existing plugin-data events. Retain the mounted plugin entry while a run is active so disabling Council drains existing runs. | Saved details reload, subscribers see committed updates, and disabling during a run still allows its answer to arrive. [Task Board lease](../../packages/plugin-task-board/src/TaskBoard.ts) |
| Host | Add a capability-gated model port for cancellable, metered calls. Add a narrow delegate port around the session runner for bounded, read-only child sessions. Reuse job delivery for the typed Council result. | Model and delegate calls enforce caller scope and limits. Only the chair's result reaches the parent chat. [Model catalogue](../../packages/plugin-providers/src/Resolve.ts) · [SessionDelegateRunner](../../packages/sessions/src/services/SessionSubAgents.ts) |
| App | Extend the existing composer context menu and transcript, and contribute run details and settings through plugin UI. | The menu, progress, answer, and child links work through the normal chat entry point. [Composer context menu](../../apps/agent-harness-app/src/features/chat/ComposerContextMenu.tsx) |

## 5. Build order

- [ ] **Chat slice** — Trace command launch from an active chat and prove job delivery can render an attributed Council answer with a run link. Build the model-backed `ask` path through storage, cancellation, and chat delivery.
- [ ] **Presets and agent slice** — Add settings, `plan`, `code-plan`, and `code-review`. Reuse catalogue binding and delegate slot and budget limits. Expose read-only agents after verifying the host enforces the tool set. Keep chair inputs labeled by role, with model and agent identities visible in run details.
- [ ] **Verification** — Add a focused golden scenario that starts a council, sends another message while it works, then sees one Council answer that the chat can follow up on. Cover deadline, quorum, chair retry, cancellation, and replay with transition tables. Verify real row and control geometry if composer chrome changes. [Golden tests](../GOLDEN.md)
- [ ] **Evidence and docs** — Record a benchmark before adding guarded prompt or tool text. Move shipped behavior into user documentation and update this spec's status.
- **Later** — `council_ask` and `council_read` use the same run service. Standalone runs and multiple rounds can follow the chat release.

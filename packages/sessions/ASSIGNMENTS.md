# Session assignments

`SessionAssignmentRunner` owns the work started for a subagent. Its `assignment` input is the canonical spelling; the legacy `delegate` input and `SessionDelegateRunner` export remain supported. The runner is available through `services/SessionAssignmentRunner` and the package's `services` entrypoint.

The existing execution transitions are unchanged:

| State | Event | Next state / invariant |
| --- | --- | --- |
| Unreserved | Start | Reserve a tree slot before creating the child |
| Reserved | Abort or boundary validation failure | Release the reservation; create no child |
| Reserved | Prepare succeeds | Create and commit the child and launch turn |
| Created | Execute | Retain approval, slot and cancellation ownership |
| Running | Complete or fail | Settle the assignment through its lifecycle |
| Running | Parent abort | Cancel the child through the existing cancellation path |
| Any reserved state | Exit | Release owned resources in the existing finally blocks |

`AssignmentLifecycle` and `SessionEnv.assignmentLifecycle` are the canonical lifecycle contract and seam. An undefined seam falls back to `delegateLifecycle`; explicit null disables that fallback. Prepare payloads include `agentName` and the compatibility field `delegate`. Legacy lifecycle types and module paths remain exported.

`AssignmentTalkTools`, `AssignmentMessages`, and `AssignmentIssues` own messaging, replies and issue notes. Their old module paths and exports forward to the same implementations. The six `agent_*` tool names and cancellation behavior remain unchanged. The rich child-list row is `SubagentSession`, returned by `listSubagents`; old list names and row types remain aliases.

## Stored compatibility

- Settings accept `assignment.review` and `limits.maxRunningSubagents`, plus `delegation.review` and `limits.maxRunningDelegates`. Normalize each layer before merging. Canonical keys win within a layer; a higher legacy layer still overrides a lower canonical layer. Effective settings also mirror the resolved values to legacy keys for existing runtime consumers.
- New launch turns include `subagent` and `assigned_by_call`, together with the legacy `delegate` and `delegated_by_call`. Worker claims exclude both launch keys. Follow-up suppression and self-edit provenance read both forms.
- Follow-up requests write both `assignment_follow_up` and `delegate_follow_up`; reply delivery reads both. The reply idempotency key and external reference remain exactly `delegate-reply:<turnId>`. Background delivery retains `job:<jobId>`.
- The review reducer accepts both `assignment_start` and legacy `delegate_start` inputs.

## Integration boundaries

The initial sessions slice (`f7f00d6fd`) builds against inventory commit `f8ebbba6d` without changing sibling packages; the core-contract follow-up below adds an integration dependency. The agent imports still use compatibility exports from `@agent-harness/agent/Delegates`: `AiDelegate` is locally named `AgentAssignment`, `AiDelegateRun` is locally named `AgentRun`, and `IAiDelegateRunner` is locally named `IAgentAssignmentRunner`. Sibling integration should switch those imported source names/module paths when its canonical exports are available. The runner accepts both input spellings to bridge callers. Runtime handoff `49e9a501d` supplies those canonical exports and retains the compatibility imports used here; it does not add a dependency for this follow-up. Its `assignmentRunner`/`assignments` paths pass both `assignment` and `delegate` for the same work, which this runner resolves once. Runtime metadata likewise dual-writes `assignment`/`assigned_by_call` and `delegate`/`delegated_by_call`; these are aliases for one execution, never separate work to count or deliver. Sessions launch turns retain `subagent` for the actor/session name, and `assignmentCallOf` chooses one call id across both key spellings.

The core-contract follow-up depends on `db51019b8` (inspect/cherry-pick for integration; it is not merged into this branch). Sessions now imports `AssignmentReviewMode`, `DEFAULT_ASSIGNMENT_REVIEW` and `agentRoleOf`, writes `AgentRole.Subagent`, and resolves active bindings in primary, canonical subagent, legacy delegate order. Returned legacy roles are normalized with the shared core helper; storage must retain its dual-read contract. Agent slot/refusal helpers, core state types/functions and error-code members still use sibling compatibility exports. Host/plugin callers can move to `assignmentLifecycle`, the canonical lifecycle types/helpers, `listSubagents`, `assignment.review`, and `maxRunningSubagents` without removing the retained aliases. The existing self-edit request adapter still accepts the legacy outer `delegate` field.

`assignment_result` formatting belongs to the agent formatter/protocol parser slice. The actual formatter in runtime handoff `49e9a501d` (`Jobs.ts`) still emits `<delegate_result ...>` pending benchmark evidence. Sessions follow-up replies call that same `jobResultText` formatter, so they also emit the legacy tag; canonical API names do not imply canonical tag emission. Protocol consumers must retain legacy-tag reads alongside canonical-tag support. The `delegate_question` block, fixed notices, tool descriptions and diagnostic `delegate_talk` unit label are preserved here. Renaming model-facing fixed text requires a benchmark report under `docs/specs/reports/` first; this package-only slice does not edit that directory or the evidence manifest. The integration lead must coordinate `assignment_question` emission with parser support and evidence. Bus `assignment.started/finished` and the `sessions.subagents` wire method also belong to sibling packages.

## Focused checks

From the repository root:

```powershell
bun run --cwd packages/sessions typecheck
bun test --cwd packages/sessions ./tests/AssignmentSettings.test.ts ./tests/AssignmentMessaging.test.ts ./tests/AssignmentRunner.test.ts ./tests/AssignmentCancellation.test.ts ./tests/AssignmentBinding.test.ts --timeout=10000
```

These tests use local stubs and no database or shared BDD fixtures. They cover alias precedence, widening checks, lifecycle selection, legacy reply replay, launch suppression, provenance, tree reservation cleanup, review event compatibility, and cancellation queue dropping with wake-up after commit.

The core-contract follow-up passed all 34 focused tests (the five files above) and the sessions source/test typecheck using a temporary copy of core from `db51019b8` with resolver overrides. The temporary copy was removed after verification; sibling source files were not changed. No bus facts are published by this slice, so the shared event parsers and single canonical publication belong to the job/storage integration. Public legacy error codes remain preserved here; integration readers can use core's `subagentErrorCodeOf`. No local replacement for a shared core helper was introduced.

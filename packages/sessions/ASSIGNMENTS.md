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

The session runner uses the shared assignment runner contract, subagent slots, state and error codes. It accepts the legacy runner input as well. Catalog launches write the subagent role and active binding lookups check primary, subagent and legacy delegate roles in order. The self-edit adapter still accepts the legacy outer `delegate` field.

`assignment_result` formatting belongs to the agent formatter/protocol parser slice. The `delegate_question` block, fixed notices, tool descriptions and diagnostic `delegate_talk` unit label are preserved here. Renaming model-facing fixed text requires a benchmark report under `docs/specs/reports/` first; this package-only slice does not edit that directory or the evidence manifest. The integration lead must coordinate `assignment_question` emission with parser support and evidence. Bus `assignment.started/finished` and the `sessions.subagents` wire method also belong to sibling packages.

## Focused checks

From the repository root:

```powershell
bun run --cwd packages/sessions typecheck
bun test --cwd packages/sessions ./tests/AssignmentSettings.test.ts ./tests/AssignmentMessaging.test.ts ./tests/AssignmentRunner.test.ts ./tests/AssignmentCancellation.test.ts ./tests/AssignmentBinding.test.ts --timeout=10000
```

These tests use local stubs and no database or shared BDD fixtures. They cover alias precedence, widening checks, lifecycle selection, legacy reply replay, launch suppression, provenance, tree reservation cleanup, review event compatibility, and cancellation queue dropping with wake-up after commit.

Status: Offline contract benchmark passed, 2026-12-20; no model quality claim.

# Personality prompt separation

The six new prompts express an analytical perspective only. They contain no tool,
permission, ability or safety policy settings. The offline benchmark checks seed
identity, assignment precedence (explicit, user, definition), explicit clearing,
snapshot stability, and separation of instructions from the user question.
The focused run of `tests/host/Personalities.test.ts` and the modified evidence
gate passed 61 tests with zero failures (245 assertions, 1.96 seconds). Existing
agent definition and Council delegate tests passed 82 cases in the preceding run.
The host typecheck remains blocked by two existing `AiUsage` export errors in the
ACP adapter. The broad root typecheck exceeded its 45-second timeout and was
stopped; the replacement scoped test typecheck completed in 8.8 seconds and
reported only the same two ACP export errors. No live model
benchmark has been run, so improvements in answer quality are unproven.

| Input state | Selection event | Result |
|---|---|---|
| Inherited definition | Set user assignment | Next turn uses assignment |
| User assignment | Set explicit Council selection | Run snapshots explicit selection |
| Any selection | Set explicit null | No personality |
| User assignment | Delete assignment | Next turn inherits definition |
| Stored run snapshot | Edit library prompt | Active run and retry retain snapshot |
| Deleted custom prompt | Resolve stale reference | No personality; chat remains usable |

The existing Council run state machine still owns cancellation, retry and stale
events. This change adds resolution before run persistence, not a second run
lifecycle. Prompt writes keep the plugin data transactional event path.

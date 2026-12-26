# Assignment persistence compatibility

The storage schema is unchanged. No migration rewrites bindings, transcripts,
metadata, event records, consumer offsets or delivery idempotency keys.

- Session-agent reads expose the canonical `subagent` role. Active lookups accept
  either `subagent` or legacy `delegate` and search both stored values. New binding
  writes canonicalize legacy input to `subagent`; primary bindings are unchanged.
- Child job writes publish `EventType.AssignmentStarted` and
  `EventType.AssignmentFinished` through the existing transactional event path.
  The guarded running-to-terminal transition still emits only once.
- Event-log reads preserve legacy `delegate.started`/`delegate.finished` names.
  Filters accept both spellings and include both stored forms.
  IDs, sequence numbers, ordering, limits, timestamps and payloads are preserved.
  Appending a legacy event name writes its canonical assignment name.
- Turn metadata is opaque and round trips unchanged, including legacy keys.
  Storage does not infer replacements for arbitrary metadata or transcript text.

Integration requirements for the other slices:

- Depends on core/event-bus commit `db51019b8`: `AgentRole.Subagent`,
  `agentRoleOf`, `EventType.AssignmentStarted/AssignmentFinished` and
  `assignmentEventTypeOf`. Storage reuses these shared compatibility helpers.
- Runtime commit `49e9a501d` exports `AgentAssignment`, `AgentRun` and
  `IAgentAssignmentRunner`, using `assignmentRunner` and `assignments` with legacy
  aliases. It dual-writes `assignment` / `assigned_by_call` and
  `delegate` / `delegated_by_call` for the same work. Consumers must read either
  spelling and count the assignment once, not once per metadata key. Worker claim
  exclusions must include both launch-marker keys: storage's `skipMetadataKeys`
  deliberately stays generic. Storage preserves all supplied keys unchanged.
- Settings owners must read stored `delegation.review` as a fallback for
  `assignment.review`. Storage preserves versioned settings JSON as supplied.
- Transcript parsers must accept old `delegate_result` / `delegate_question`
  alongside canonical `assignment_result` / `assignment_question` tags. Runtime
  `packages/agent/src/tools/Jobs.ts` at `49e9a501d` still emits `<delegate_result>`
  pending benchmark evidence; this is current emission, not only historical data.
  Storage keeps transcript text opaque. Existing `delegate-reply:<turnId>`
  delivery identities need to remain recognized.
- Wire/API compatibility owners must translate legacy client subscriptions and
  responses as required. Interpret replayed facts with `parseAssignmentFact`;
  storage preserves their historical names and does not duplicate events.

Focused development check (no shared database):

```sh
bun test ./packages/storage/tests/AssignmentCompatibility.test.ts --timeout=10000
```

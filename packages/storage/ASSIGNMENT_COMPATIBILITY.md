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
- Session/agent consumers must read both legacy `delegate` / `delegated_by_call`
  metadata and their chosen new keys. Worker claim exclusions must include both
  launch-marker keys: storage's `skipMetadataKeys` deliberately stays generic.
- Settings owners must read stored `delegation.review` as a fallback for
  `assignment.review`. Storage preserves versioned settings JSON as supplied.
- Transcript parsers must accept old `delegate_result` / `delegate_question`
  alongside `assignment_result` / `assignment_question`. Existing
  `delegate-reply:<turnId>` delivery identities need to remain recognized.
- Wire/API compatibility owners must translate legacy client subscriptions and
  responses as required. Interpret replayed facts with `parseAssignmentFact`;
  storage preserves their historical names and does not duplicate events.

Focused development check (no shared database):

```sh
bun test ./packages/storage/tests/AssignmentCompatibility.test.ts --timeout=10000
```

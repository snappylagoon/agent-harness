# Notifications

The `notifications` package (`packages/notifications`) turns bus events into notifications a person sees: an inbox row, an OS notice on the one window that should show it, and an optional extra channel. Design: docs/specs/EVENT_BUS_PLAN.md, section 3.6. The bus itself is in [EVENT_BUS.md](EVENT_BUS.md).

The service is one durable bus consumer named `notifications` (source of what it publishes: `host`), started by the host at the first use of its bus and stopped on dispose. The id of a notification derives from the id of its event, so a replay after a lease takeover finds the row and creates nothing twice. A notification carries ids, a kind and a fixed title, never message text or tool output.

## Rules

`NOTIFICATION_RULES` (`src/Rules.ts`) is the table of which events notify. The first matching rule wins; the consumer filter is the set of its patterns.

| Event | Condition | Kind | Title |
|---|---|---|---|
| `turn.waiting` | `reason` is `approval` | `approval_needed` | Approval needed |
| `turn.waiting` | `reason` is `question` | `question_waiting` | A question is waiting |
| `turn.ended` | `state` is `completed` | `turn_finished` | Turn finished |
| `turn.failed` | always | `turn_failed` | Turn failed |
| `turn.cancelled` | always | `turn_failed` | Turn failed |
| `self_edit.approval_requested` | always | `self_edit_approval` | Self-edit approval needed |
| `issue.assigned` | `assignee_kind` is `person` | `issue_assigned` | Issue assigned to you |
| `issue.commented` | always | `issue_commented` | New comment on an issue |

## Recipients

Each rule names who is told; the service resolves the people of a match (`resolveRecipients`, `src/Rules.ts`) and runs the rest of the pipeline once per person. The host injects the lookups (`notificationRecipients`, `packages/host/src/methods/Notifications.ts`), so the package stays storage-free. With no context every notification is for the local person (`local`).

| Resolver | People | Used by |
|---|---|---|
| `owner` (default) | the owner of the session | question, turn and self-edit kinds |
| `eligible_approvers` | `eligibleApprovers` of `packages/sessions`: who may run the origin session of the ask (its owner, and for a bound session the project's owner and people) | `approval_needed` |
| `issue_assignee` | the assignee when a person, minus the actor of the event | `issue_assigned` |
| `issue_participants` | the assignee (a person) and the creator, minus the actor | `issue_commented` |

The issue kinds have no session: their rows are sessionless and visible to their recipient. The host notice `events_lost` is for the operator (the local person).
Approval claims: `approval.claimed` and `approval.released` (`approval_id`, `session_id`, `actor_id`, `actor_kind`) are state changes for the app's queries; no rule notifies on them. `approval.settled` now carries `actor_id` and `actor_kind` (who answered). `eligibleApprovers` (`packages/sessions`, derived from `sessionAccess(Run)`) is the seam for the `approval_needed` rule: it names the people to tell.

The de-duplication key (`subject`) is the ask id for a waiting kind and the session id for a turn kind.

## Channels

| Channel id | What it does |
|---|---|
| `inbox` | The row in the `notifications` table, read by `notifications.list`. Built in. |
| `os` | The OS notice: not a delivery by the server but the field `os_client_id` of `notification.created`, which names the one client that shows it (see Presence). |
| `webhook` | A `Channel` added with `NotificationService.addChannel` or the `channels` option. The id exists in the preferences; the host registers no such channel today, so it has no effect until one is added. |

## Preferences

A boolean per kind and per channel (`inbox`, `os`, `webhook`), all on by default, **per person**: `notifications.settings.get` and `set` read and write the caller's own rows (`notification_preferences`), so a person's choice never changes another's delivery. `set` changes only what it names; unknown keys and non-boolean values are ignored. A person with no rows reads the legacy host-wide setting as their default: the JSON file named by `AGENT_HARNESS_NOTIFICATION_PREFERENCES` (host option `notificationPreferences`), in memory when none is set; their first `set` writes all their rows and the file is no longer read for them. When every channel of a kind is off for a person, no row is made for them.

## Inbox state per person

A notification is one fact row plus a recipient row per person (`notification_recipients`, with that person's `seen_at` and `dismissed_at`). `notifications.list`, `mark_seen` and `dismiss` act on the caller's own recipient row: marking seen clears only the caller's badge and the count is the caller's own. The `visibleTo` session check stays on top. Read-side fallback: a row with no recipient rows (written before recipients existed) is visible to everyone with the row's own `seen_at` and `dismissed_at`. Nothing is migrated.

## De-duplication and coalescing

- **Replay.** The bus is at-least-once, so on a handover or a lease takeover the same event can arrive twice. An event whose notification id (`ntf_<event id>`) exists already does nothing: the row is the durable proof and survives a restart. An event that left no row (the inbox is off and only the webhook channel took it) is covered by a set of the last 1000 handled event ids (`RECENT_EVENT_IDS`), which lives in the process: a redelivery after a restart of such an event can reach the channel again, and the webhook receiver dedupes by `webhook-id`.
- **Unseen repeat.** While a notification of the same `(kind, subject)` is unseen in a person's inbox, another one is not made for that person. Once it is seen or dismissed, a new one is.
- **Coalescing.** `turn_finished` and `turn_failed` are coalesced: a burst of the same kind inside 5 s (`DEFAULT_COALESCE_MS`) is one notification. Approvals and questions are never coalesced: a person needs each.
- **Focus.** An event for a session that some client has focused creates nothing: the person is looking at it.

## Presence and the one-client OS rule

A client reports `presence.set { client_id, visible, focused_session_id }` when it changes and as a heartbeat every 15 s. The server keeps it in memory only; a client is forgotten after 45 s of silence or when the socket that sent the report closes (`removePresence`). `chooseOsClient` picks `os_client_id`: none when a client has that session focused; else the visible client with the latest report; else the latest client that reported; else none. The choice is made per recipient among the clients of that person (a report names its person): exactly one window of each recipient shows the OS notice, however many are open, and a window of another person is never chosen.

**Presence v2: person, viewers and typing.** The entry of a client is `{ client_id, person_id, visible, focused_session_id, typing_session_id, at, typing_until }`. `person_id` is the authenticated caller, never a parameter. A `client_id` is bound to the person that reports it first: a second person reporting the same id is refused (`presence_client_bound`). `presence.set` takes an optional `typing` (default false): `true` marks the person as typing in `focused_session_id` for 5 s, so a client that stops reporting stops typing by itself; `false` (or a report without it) ends it. Only the fact is reported, never the text. `presence.watch { session_id }` (WebSocket, scope `sessions:read`, the caller must be able to view the session) yields `{ kind: "snapshot", viewers }` and then `{ kind: "changed", viewers }` with the whole list after each change; a viewer is `{ person_id, client_id, focused, typing }`. It has no log position and no replay: a reconnect gets a new snapshot. Presence is in memory, never stored, never on the bus or in the event log, so it is seen by one server process only (viewers on another process are not). The scope of `presence.set` stays `notifications:write`.

## Wire

| Method | Scope | Params | Result |
|---|---|---|---|
| `notifications.list` | `notifications:read` | `include_seen?`, `limit?` | `items[]` (`id`, `kind`, `title`, `session_id`, `created_at`, `seen_at`, `dismissed_at`), `unseen_count`; only sessions the caller may view, newest first |
| `notifications.mark_seen` | `notifications:write` | `ids` or `all` | the rows changed |
| `notifications.dismiss` | `notifications:write` | `ids` | the rows changed |
| `notifications.settings.get` | `notifications:read` | none | the preferences |
| `notifications.settings.set` | `notifications:write` | `preferences` | the preferences |
| `presence.set` | `notifications:write` | `client_id`, `visible`, `focused_session_id`, `typing` (optional) | `{}` |
| `presence.watch` (stream) | `sessions:read` | `session_id` | `snapshot`, then `changed`: `viewers` of `{ person_id, client_id, focused, typing }` |

Bus events (ids only): `notification.created` (`notification_id`, `kind`, `session_id`, `recipient_id`, `os_client_id`; one event per recipient; subject the notification id) and `notification.seen` (`notification_id`, `kind`, `session_id`, `recipient_id`; one per row marked seen or dismissed, so every window of that person clears its badge). `events.read` and `events.subscribe` deliver either only to the person named by `recipient_id`, checked before the session view and for an operator too; an event with no `recipient_id` (written before this) keeps the session-view rule. The CLI is `agha notifications list|seen|dismiss|settings`. `IHost` has `listNotifications`, `markNotificationsSeen`, `dismissNotifications`, `getNotificationSettings(caller)`, `setNotificationSettings(caller, change)`, `setPresence` and `removePresence`.

## Compatibility

An old client against a new host is unchanged: the wire shapes of the methods did not change, and it reads and writes its own person's state. A new client against an old host shares one set of preferences and one inbox (the old behaviour); `recipient_id` is simply absent from its events.

## The desktop app

`apps/agent-harness-app/src/features/notifications` reads the inbox with `notifications.list` and one `events.subscribe` of `notification.*`: nothing is polled. The badge shows the unseen count and clears on a `notification.seen` of any client. Each window reports its presence every 15 s with a client id made once per window, and shows the OS notice only when `os_client_id` is its own.

## Tests

`tests/notifications` (`Rules.test.ts`, `Service.test.ts`, `Presence.test.ts`), `tests/api/Notifications.test.ts` (the wire over a real host) and `tests/app/NotificationsUi.tsx` (inbox and badge).

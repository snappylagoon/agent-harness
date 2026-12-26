# Notifications

The `notifications` package (`packages/notifications`) turns bus events into notifications a person sees: an inbox row, an OS notice on the one window that should show it, and an optional extra channel. Design: docs/specs/EVENT_BUS_PLAN.md, section 3.6. The bus itself is in [EVENT_BUS.md](EVENT_BUS.md).

The service is one durable bus consumer named `notifications` (source of what it publishes: `host`), started by the host at the first use of its bus and stopped on dispose. The id of a notification derives from the id of its event, so a replay after a lease takeover finds the row and creates nothing twice. A notification carries ids, a kind and a fixed title, never message text or tool output.

## Rules

`NOTIFICATION_RULES` (`src/Rules.ts`) is the table of which events notify. The first matching rule wins; the consumer filter is the set of its patterns.

| Event | Condition | Kind | Title |
|---|---|---|---|
| `session.approval_asked` | request committed | `approval_needed` | Approval needed |
| `session.question_asked` | request committed | `question_waiting` | A question is waiting |
| `session.hook_observed` | session or child lifecycle hook | corresponding lifecycle kind | fixed label for the hook |
| `turn.ended` | `state` is `final_answer` (or legacy `completed`) | `turn_finished` | Turn finished |
| `turn.ended` | `state` is `exhausted` or `timed_out` | `turn_failed` | Turn failed |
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

A boolean per kind and channel (`inbox`, `os`, `webhook`, `sound_default`, `sound_chime`, `sound_bell`, `sound_custom`, `sound_when_focused`), **per person**. `notifications.settings.get` and `set` read and write the caller's own rows (`notification_preferences`). `set` merges named channels with current settings. A person with no rows may inherit the defaults from `AGENT_HARNESS_NOTIFICATION_PREFERENCES` (host option `notificationPreferences`). Desktop notifications and bundled sounds are enabled by default for session questions, approval requests, finished turns, failed turns and sub-agent completion. Other session lifecycle alerts are off by default. Saved choices take precedence over the new defaults.

## Session hooks

Open **Settings → Hooks** (under General) to configure desktop notices and choose **Off**, **Chime**, **Bell**, or **Default** where a bundled clip is available. Questions and approvals share a clip. Finished turns, failed turns and sub-agent completions each have their own. In the desktop app, **Browse for a sound** imports WAV, MP3, AAC in M4A, or FLAC up to 16 MB. Playback is limited to 30 seconds. The app copies the audio into `hook-sounds` under its app data root so it survives updates and removal of the original file. **Preview sound** and hook notifications use the same native audio output. A client without the custom file plays the bundled default for that event if available, or the built-in chime.

Toasts and sounds have independent controls, and the host selects a single eligible window. A session already in focus suppresses inbox rows and desktop toasts. Its hook sound plays where the per-event **When focused** toggle (stored in `sound_when_focused`; **Play sounds while focused** sets all of them) is on, which is the default for finished turns, failed turns, questions and approval requests. A successful sub-agent turn skips the generic **Turn finished** notice across all channels. **Sub-agent finished** covers it independently. Child failures still follow the failure rule.

An operator can save one executable and argument list per event when script execution is configured. The managed desktop keeps script definitions in `session-hook-scripts.json` in its app data folder. A standalone host can set `AGENT_HARNESS_SESSION_HOOK_SCRIPTS` to a config file path. Scripts run on the host with an absolute executable path, a separate argument list and a 15-second deadline. They receive JSON containing the event, timestamp, IDs and status on standard input. The Settings page shows the current host process's latest run status. Configure an interpreter as the executable if the script requires one.

The session journal emits the question and approval hooks only once per committed request event. A later suspension updates waiting state independently of the notification. A sub-agent's question to its parent has its own lifecycle hook.

## Inbox state per person

A notification is one fact row plus a recipient row per person (`notification_recipients`, with that person's `seen_at` and `dismissed_at`). `notifications.list`, `mark_seen` and `dismiss` act on the caller's own recipient row: marking seen clears only the caller's badge and the count is the caller's own. The `visibleTo` session check stays on top. Read-side fallback: a row with no recipient rows (written before recipients existed) is visible to everyone with the row's own `seen_at` and `dismissed_at`. Nothing is migrated.

## De-duplication and coalescing

These rules limit inbox rows, toasts and webhooks, never the sound: a repeat or a coalesced notice still plays it, unless the sound is off. Viewing a session (`sessions.mark_seen`) marks its notices seen.


- **Replay.** The bus is at-least-once, so on a handover or a lease takeover the same event can arrive twice. An event whose notification id (`ntf_<event id>`) exists already does nothing: the row is the durable proof and survives a restart. An event that left no row (the inbox is off and only the webhook channel took it) is covered by a set of the last 1000 handled event ids (`RECENT_EVENT_IDS`), which lives in the process: a redelivery after a restart of such an event can reach the channel again, and the webhook receiver dedupes by `webhook-id`.
- **Unseen repeat.** While a notification of the same `(kind, subject)` is unseen in a person's inbox, another one is not made for that person. Once it is seen or dismissed, a new one is.
- **Coalescing.** `turn_finished` and `turn_failed` are coalesced: a burst of the same kind inside 5 s (`DEFAULT_COALESCE_MS`) is one notification. Approvals and questions are never coalesced: a person needs each.
- **Focus.** An event for a session that some client has focused creates no inbox row, webhook delivery or OS toast: the person is looking at it. If that event also has a sound and `sound_when_focused` enabled, a sound-only `notification.created` event still targets the focused window.

**Why was there no notice?** Each decision for each person is one `notice` line in the host log (docs/LOGGING.md): `delivered` (with the window chosen for the toast), `skipped_focused`, `skipped_disabled`, `skipped_unseen_duplicate` or `skipped_coalesced`. The chosen window then reports what it did as a `client_event` line with `event: "notice"` and `name` `shown`, `skipped_stale`, `permission_denied`, `unsupported` or `failed`. Together the two lines say where a missing notice was lost. Tests: `tests/notifications/Service.test.ts`, `tests/app/NoticeResult.test.ts`.

## Presence and the one-client OS rule

A client reports `presence.set { client_id, visible, focused_session_id }` when it changes and as a heartbeat every 15 s. The server keeps it in memory only; a client is forgotten after 45 s of silence or when the socket that sent the report closes (`removePresence`). `chooseOsClient` picks `os_client_id`: none when a client has that session focused; else the visible client with the latest report; else the latest client that reported; else none. The choice is made per recipient among the clients of that person (a report names its person): exactly one window of each recipient shows the OS notice, however many are open, and a window of another person is never chosen.

**Presence v2: person, viewers and typing.** The entry of a client is `{ client_id, person_id, visible, focused_session_id, typing_session_id, at, typing_until }`. `person_id` is the authenticated caller, never a parameter. A `client_id` is bound to the person that reports it first: a second person reporting the same id is refused (`presence_client_bound`). `presence.set` takes an optional `typing` (default false): `true` marks the person as typing in `focused_session_id` for 5 s, so a client that stops reporting stops typing by itself; `false` (or a report without it) ends it. Only the fact is reported, never the text. `presence.watch { session_id }` (WebSocket, scope `sessions:read`, the caller must be able to view the session) yields `{ kind: "snapshot", viewers }` and then `{ kind: "changed", viewers }` with the whole list after each change; a viewer is `{ person_id, client_id, focused, typing }`. It has no log position and no replay: a reconnect gets a new snapshot. Presence is in memory, never stored, never on the bus or in the event log, so it is seen by one server process only (viewers on another process are not). The scope of `presence.set` stays `notifications:write`.

## Wire

| Method | Scope | Params | Result |
|---|---|---|---|
| `notifications.list` | `notifications:read` | `include_seen?`, `limit?` | `items[]` (`id`, `kind`, `title`, `session_id`, `session_title`, `session_kind` (`chat`, `council`, `project` or `sub_agent`), `project_name`, `created_at`, `seen_at`, `dismissed_at`), `unseen_count`; only sessions the caller may view, newest first |
| `notifications.mark_seen` | `notifications:write` | `ids` or `all` | the rows changed |
| `notifications.dismiss` | `notifications:write` | `ids` | the rows changed |
| `notifications.settings.get` | `notifications:read` | none | the preferences |
| `notifications.settings.set` | `notifications:write` | `preferences` | the preferences |
| `notifications.hook_scripts.get` | `admin:operator` | none | script availability, configuration and latest run status |
| `notifications.hook_scripts.set` | `admin:operator` | `kind`, `script` (or null to remove) | updated script configuration and status |
| `presence.set` | `notifications:write` | `client_id`, `visible`, `focused_session_id`, `typing` (optional) | `{}` |
| `presence.watch` (stream) | `sessions:read` | `session_id` | `snapshot`, then `changed`: `viewers` of `{ person_id, client_id, focused, typing }` |

Bus events: `notification.created` carries `notification_id`, `kind`, `session_id`, `recipient_id`, and `os_client_id`. It can include `sound` and `sound_client_id`, and supplies the fixed `title` for a toast without an inbox row. `notification.seen` carries `notification_id`, `kind`, `session_id`, and `recipient_id` so every window of that person clears its badge. Both events are visible only to the named recipient. Legacy events without a recipient still use session visibility. The CLI is `agha notifications list|seen|dismiss|settings`. `IHost` has `listNotifications`, `markNotificationsSeen`, `dismissNotifications`, `getNotificationSettings(caller)`, `setNotificationSettings(caller, change)`, `setPresence` and `removePresence`.

## Compatibility

An old client against a new host is unchanged: the wire shapes of the methods did not change, and it reads and writes its own person's state. A new client against an old host shares one set of preferences and one inbox (the old behaviour); `recipient_id` is simply absent from its events.

## The desktop app

`apps/agent-harness-app/src/features/notifications` reads the inbox with `notifications.list` and one `events.subscribe` of `notification.*`: nothing is polled. The badge shows the unseen count and clears on a `notification.seen` of any client. Each window reports its presence every 15 s with a client id made once per window, and shows the OS notice only when `os_client_id` is its own.

## Tests

`tests/notifications` (`Rules.test.ts`, `Service.test.ts`, `Presence.test.ts`), `tests/api/Notifications.test.ts` (the wire over a real host) and `tests/app/NotificationsUi.tsx` (inbox and badge).

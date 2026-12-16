# Browser access profiles

A **browser access profile** is a name, a description, a **mode** and a list of **domain patterns**: a person's named allow list or deny list for the browser tools. Profiles are host-wide rows (no tenant). Only the host reads a profile; it is never in a `browser_*` input schema and never shown to the model.

This page says what is built: the profile, its storage, the four methods, the event, the version history and the evaluation (what a profile does to `open`, `navigate` and a redirect). Attaching profiles to a session or project is a later slice of [the plan](specs/2026-12-16-browser-access-profiles-plan.md); no browser tool, skill text, system prompt or agent file changed.

Not to be confused with `BrowserProfileMode` (`fresh` or `site`), the webview data profile of an `open` action. The profile here is `BrowserAccessProfileMode`.

## The profile

| Field | Rule |
|---|---|
| `id` | Slug of the name, stable across renames (`profile_id` on put replaces). |
| `name` | Trimmed, 1 to 80 characters, has a letter or digit, unique. |
| `description` | At most 300 characters. |
| `mode` | `allow_list` or `deny_list` (`BrowserAccessProfileMode` in core; the protocol mirrors it and `tests/host/BrowserProfiles.test.ts` keeps them equal). |
| `patterns` | A lowercase host, or `*.` plus a host. Trimmed, lowercased, de-duplicated, at most 200 entries of at most 253 characters. No IP address, port, path, scheme, credentials or bare `*`. `*.x` matches subdomains at any depth, not the apex `x`; list both to cover both. |
| `revision` | 12 hex characters of the sha256 of name, description, mode and patterns (`browserProfileRevision`); it does not move for anything else. |

The pattern validator and the matcher are pure functions of `packages/protocol/src/BrowserAutomation.ts` (`parseBrowserProfilePatterns`, `browserProfilePatternMatches`, `domainDenied`, `browserProfileVerdict`).

## Methods

| Method | Route | Access | Errors |
|---|---|---|---|
| `browser_profiles.list` | `GET /api/v1/harness/browser-profiles` | any caller | none |
| `browser_profiles.get` | `GET /api/v1/harness/browser-profiles/{profile_id}` (an id, or a name when no profile has that id) | any caller | `browser_profile_not_found` (404) |
| `browser_profiles.put` | `PUT /api/v1/harness/browser-profiles` | tenant admin (`config:admin`) | `browser_profile_name_taken` (409), `browser_profile_invalid_pattern` (422), `invalid_input` |
| `browser_profiles.delete` | `DELETE /api/v1/harness/browser-profiles/{profile_id}` | tenant admin (`config:admin`) | `browser_profile_not_found` (404) |

`put` answers `{ profile }` with the `revision`; a put of identical content changes nothing and emits nothing.

## Events

`browser_profiles.changed` (`profile_id`) is emitted in the unit of the write, once per real change and on a delete that removed a row. It is host-wide, so it is delivered to every caller in the host's tenant like `tool_groups.changed`.

## Version history

Profiles are a version kind, `browser_profile` (key: the profile id; content `{ name, description, mode, patterns }`). Each `put` records a version. A `delete` records the current content (when not recorded yet) and then a tombstone, before the row is removed; when the history is kept and fails, the delete is refused with `version_record_failed`. A restore goes through the normal write path, so the validation runs again; restoring a tombstone deletes the profile. A host without a history store records nothing.

## Evaluation

`prepareBrowserAction` takes an optional, host-set `restriction` (the attached profiles with their id, name, revision, mode and patterns; never a model argument). The order: the always-refused origin rules run first and a profile never widens them; a matching deny pattern refuses and wins over every grant (`approved_origins`, `any_public`, the implicit grant); with an `allow_list` an origin that matches no pattern is refused, and several allow lists must all match; an empty allow list refuses everything; then the existing consent grant matching runs unchanged (a profile never mints consent). With no restriction a public site is open as today.

It is enforced at `open` (the requested origin), at `navigate` on an existing page (the target origin) and on the `opened` receipt (a redirect target the profile refuses is not committed, like the task allowlist). The restriction is stored on the action record; its profile ids and revisions are part of the request hash. A refusal carries `profile_refused` and names the profile and the rule (never the pattern list); the refusal text tells the model to change or detach the profile in Settings.

# Browser access profiles

A **browser access profile** is a name, a description, a **mode** and a list of **domain patterns**: a person's named allow list or deny list for the browser tools. Profiles are host-wide rows (no tenant). Only the host reads a profile; it is never in a `browser_*` input schema and never shown to the model.

This page says what is built: the profile, its storage, the four methods, the event and the version history. The evaluation (what a profile does to `open`, `navigate` and a redirect) is built in slice 2 of [the plan](specs/2026-12-16-browser-access-profiles-plan.md). Attaching a profile to an agent or a session and the editor stay planned for later slices. No browser tool, skill text, system prompt or agent file changed.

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

`prepareBrowserAction` (`packages/sessions/src/services/BrowserAutomation.ts`) evaluates the resolved restriction in this order:

1. The always-refused origin rules (`automationOrigin`, `public_origin`: loopback, private, IP address, credentials, non-http(s)) run first. A profile never widens them.
2. A matching deny pattern refuses, and beats `approved_origins`, `any_public` and the implicit grant. In a `deny_list` every pattern is a deny pattern.
3. With an `allow_list`, an origin that matches no pattern is refused. An empty allow list refuses everything.
4. A `deny_list` that does not match, or no profile, refuses nothing more.
5. Then the existing consent grant matching runs unchanged. A profile restricts; it never mints or replaces consent.

With no profile a public site is open to any public site, as before.

### Enforcement points

| Point | Check | On refusal |
|---|---|---|
| `open` | The target origin, before grant matching. | The action is refused with `profile_refused`. |
| `navigate` on an existing page | The target origin, using the restriction stored on the page's action record. | The action is refused with `profile_refused`. |
| `opened` receipt (redirect target) | The origin the page really reached, read from the stored action record. | The receipt is not committed, like a failing task allowlist. |

### Refusal

The refusal code is `profile_refused` (`BrowserRefusalCode.ProfileRefused`, wire snake_case). Its text names the profile and the rule that matched (a deny pattern, or no allow pattern matched), never the whole list. It tells the person to change or detach the profile in Settings, never a route around it. `browserRefusalText` (`packages/host/src/browser/Tools.ts`) picks that hint before the consent hints.

### Host-set restriction

The resolved restriction is a trusted input of `prepareBrowserAction`, stored on the action record. It is never in a `browser_*` input schema and never readable by the model. `requestHash` includes the profile ids and revisions, so a changed profile is a different request. The pure helpers are `BrowserProfileRestriction` and `browserRestrictionVerdict` in `packages/protocol/src/BrowserAutomation.ts`, built on `browserProfileVerdict` and `domainDenied`; there is no second matcher.

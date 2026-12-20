# Browser access profiles

A **browser access profile** is a name, a description, a **mode** and a list of **domain patterns**: a person's named allow list or deny list for the browser tools. Profiles are host-wide rows (no tenant). Only the host reads a profile; it is never in a `browser_*` input schema and never shown to the model.

This page says what is built: the profile, its storage, the four methods, the event, the version history, the evaluation at `open`, `navigate` and a redirect, attaching a profile to a session type, an agent or a session, the pickers, the Settings editor and the CLI (the six slices of [the plan](specs/2026-12-16-browser-access-profiles-plan.md)). The **Browser** tab under **Settings > This app** (operators only) lists the profiles with search, New, Edit and Delete; the editor is a dialog whose lifecycle is one reducer (`features/settings/BrowserProfileEditor.ts`: new, editing, outdated, saving, failed), with the mode, a pattern box (one per line) and a live check of a sample origin against the draft. `browser_profiles.changed` refreshes the list and marks an open draft outdated. No browser tool, skill text, system prompt or agent file changed. The live proof on the real app is pending for the owner (see Limits).

Not to be confused with `BrowserProfileMode` (`fresh` or `site`), the webview data profile of an `open` action. The profile here is `BrowserAccessProfileMode`.

## The profile

| Field | Rule |
|---|---|
| `id` | Slug of the name, stable across renames (`profile_id` on put replaces). |
| `name` | Trimmed, 1 to 80 characters, has a letter or digit, unique. |
| `description` | At most 300 characters. |
| `mode` | `allow_list` or `deny_list` (`BrowserAccessProfileMode` in core; the protocol mirrors it and `tests/host/BrowserProfiles.test.ts` keeps them equal). |
| `patterns` | A lowercase host, or `*.` plus a host. Trimmed, lowercased, de-duplicated, at most 200 entries of at most 253 characters. No IP address, port, path, scheme, credentials or bare `*`. `*.x` matches subdomains at any depth, not the root `x`; list both to cover both. |
| `revision` | 12 hex characters of the sha256 of name, description, mode and patterns (`browserProfileRevision`); it does not move for anything else. |

The app imports the wire words (`packages/core/src/BrowserProfiles.ts`), so that file has no `node:` import. The revision hash needs `node:crypto` and lives in `packages/core/src/BrowserProfileRevision.ts`, which only the host and sessions use; `tests/guards/BrowserSafeImports.test.ts` fails when anything the app imports reaches a `node:` or `bun:` module.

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

The refusal code is `profile_refused` (`BrowserRefusalCode.ProfileRefused`, wire snake_case). Its text names the profile and the rule that matched (a deny pattern, or no allow pattern matched), never the whole list. It tells the person to change or detach the profile in Settings, never a route around it. `browserRefusalText` (`packages/plugin-browser-tools/src/Tools.ts`) picks that hint before the consent hints.

### Host-set restriction

The resolved restriction is a trusted input of `prepareBrowserAction`, stored on the action record. It is never in a `browser_*` input schema and never readable by the model. `requestHash` includes the profile ids and revisions, so a changed profile is a different request. The pure helpers are `BrowserProfileRestriction` and `browserRestrictionVerdict` in `packages/protocol/src/BrowserAutomation.ts`, built on `browserProfileVerdict` and `domainDenied`; there is no second matcher.

## Attaching a profile

A profile is attached by name, in three places, and every name that is set applies:

| Place | Where it is written |
|---|---|
| The session type | the type's settings: `agent.browser.profile` (operator only) |
| The agent | the agent file's `browser_profile` (docs/AGENTS.md), read from the snapshot taken when the session was bound |
| The session | the session's own settings: `agent.browser.profile` |

The settings ladder merges these into one winning name (session over agent over type), but the **restriction is not the winner's**: the host resolves the name each layer sets (`browserProfileNames`, `resolveBrowserRestriction` in `packages/sessions/src/BrowserProfileResolution.ts`) and all the profiles found apply together, as the evaluation above says (deny wins; every allow list must name the origin, so allow lists intersect; no name found means open to any public site). A lower layer is therefore never widened by a higher one: a session that names a wider allow list than its agent's still cannot reach what the agent's list leaves out.

| Type | Agent | Session | Result for an origin |
|---|---|---|---|
| none | none | none | open to any public site |
| deny `a` | allow `a`, `b` | none | `a` refused (deny wins), `b` allowed, `c` refused |
| none | allow `a`, `b` | allow `b` | only `b` |
| allow `a` | none | deny `a` | everything refused: `a` by the deny (deny wins), the rest by the allow list |

In short: every name that is set (type, agent, session) applies together; deny wins; allow lists intersect; the always-refused origin rules run first; no name found means open to any public site.

**Missing name.** A name no profile has now has the status `missing` (the same word as a skill reference): it adds nothing and blocks nothing, and the session still runs with the other layers' profiles. `browserProfileStatuses` (`packages/host/src/methods/BrowserProfiles.ts`) answers each name's layer, status and revision for a session, so the person can be warned that a name points at nothing. A profile lookup that fails during a turn is reported through the host's note-skipped log and counts as missing for that turn; it never breaks the turn.

**Snapshot.** Binding an agent records `browserProfile: { name, revision }` in the session agent's snapshot (revision `null` when no profile had the name). The revision is the content revision, so a changed profile is visible against what was bound. The agent's own revision hash includes the `browser_profile` field.

**Host-side only.** The host port resolves the restriction (`sessionBrowserRestriction`) and the plugin `browser-tools` reads it lazily at the first action of a turn (the turn-tools factory has a 2 s limit, so it must not wait for it); the port passes it to `prepareBrowserAction`. It is in no `browser_*` input schema, tool result or note: a request cannot attach, change or read a profile. The always-refused origin rules still run first and a profile never widens them.

## Pickers and consent

**The picker.** The profile is attached by **name** from a picker: in the agent editor (`browser_profile`), in the session type settings and in the session settings (`agent.browser.profile`). The picker kind is `browser_profiles`; its list is the profile list (`browser_profiles.list`), so it refreshes when a profile changes. A name the machine lacks shows a `missing` warning, derived in the app from that list; it adds no restriction (see "Missing name" above).

**Load allow list into origins.** The session **Browser consent** tab has an access profile select and a **Load allow list into origins** button above the origins field. It only fills the text; the person still presses **Review consent** and **Approve browser access**, so nothing is granted by loading. Every loaded line goes through the same origin validation as a typed one.

| Chosen profile | What the action does |
|---|---|
| Allow list, exact hosts | Each host becomes `https://<host>`; new distinct lines are added to the lines already in the field |
| Deny list | The button stays disabled and says a deny list has no consent equivalent: it only refuses sites |
| Wildcard pattern (`*.host`) | Skipped and counted: "N wildcard patterns were skipped: consent needs exact origins" |
| More than 16 origins in all | Loading stops at the grant cap (`BROWSER_CONSENT_MAX_ORIGINS`, 16); the rest is counted: "N more were not loaded: a grant holds at most 16 origins" |
| Allow list with no exact host | Nothing is loaded; the dialog says so |

The pure part is `loadProfileOrigins` (`apps/agent-harness-app/src/features/automation/ConsentProfile.ts`); the notices are view state cleared when the person edits the field.

## CLI

`agha browser-profiles` (`apps/agent-harness-cli/src/commands/BrowserProfiles.ts`) maps one to one onto the four methods:

| Command | Method | Notes |
|---|---|---|
| `browser-profiles ls` | `browser_profiles.list` | Any caller. |
| `browser-profiles get <profile-id>` | `browser_profiles.get` | Any caller; an id, or a name when no profile has that id. |
| `browser-profiles put <name> --mode --pattern --description --id` | `browser_profiles.put` | Admin. `--mode` is `allow_list` or `deny_list`; `--pattern` is repeatable; `--id` replaces an existing profile (a rename keeps the id). |
| `browser-profiles delete <profile-id> --yes` | `browser_profiles.delete` | Admin. Asks first; `--yes` skips the question. |

## What a profile can never do

- Widen the always-refused origin rules (`automationOrigin`, `public_origin`): they run first.
- Grant or replace consent: it only restricts. Loading an allow list into the consent origins grants nothing.
- Appear in a `browser_*` input schema, a tool result or a note, or be read by the model.
- Change a tool description, the skill text, a system prompt or an agent file (the evidence gate is untouched).

## Limits

- At most 200 patterns of at most 253 characters; name at most 80 characters, description at most 300.
- No IP address, port, path, scheme, credentials or bare `*`. `*.x` matches subdomains, not the root `x`.
- A consent grant holds at most 16 origins (`BROWSER_CONSENT_MAX_ORIGINS`), which caps **Load allow list into origins**.
- Profiles are host-wide, not per tenant.
- Live proof: the live scenarios `deny profile` and `no profile open` are defined in `tests/e2e/BrowserSkill.ts` (see [BROWSER.md](BROWSER.md#access-profiles)) but have not been run on the real app: pending for the owner.

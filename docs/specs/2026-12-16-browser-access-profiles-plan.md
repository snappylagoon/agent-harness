Status: Built (all six slices); live proof pending. Slice 1 (contract and storage) is built: core words, pattern parser and matcher, record, repository and table, event, the four protocol and host methods, version kind, conformance and registry rows (see [BROWSER_PROFILES.md](../BROWSER_PROFILES.md)); slice 2 (evaluation) is built; slice 3 (association through the settings ladder: agent `browser_profile`, `agent.browser.profile` on a type and a session, host-side resolution at turn build, missing-name status, snapshot name and revision) is built; slice 4 is built; slice 5 (pickers and the consent action "Load allow list into origins") is built; slice 6 (CLI `agha browser-profiles`, docs, definitions of the live scenarios `deny profile` and `no profile open`) is built; the live proof run on the real app is pending for the owner. Written 2026-12-16 from a read-only investigation of the browser consent chain, the settings ladder and the tool groups slice. The decisions in section 9 are defaults the author chose; each can be changed before slice 1.

# Browser access profiles: plan — 2026-12-16

Builds on [Engine-neutral browser agent layer](2026-12-15-engine-neutral-browser-agent-plan.md) and [BROWSER.md](../BROWSER.md) ("Agent control of a visible page", "Browser consent", "Login handoff and task allowlist"), [TOOL_GROUPS.md](../TOOL_GROUPS.md) (the template for a named, editable collection) and [VERSION_HISTORY_AND_PICKERS_PLAN](VERSION_HISTORY_AND_PICKERS_PLAN.md) (versioned documents and pickers).

## 1. Goal

A person creates, edits, deletes and loads named **browser access profiles** (an allow list or a deny list of sites) and attaches one to an agent, a session type or a session. The browser tools stay usable on any public website by default: no profile means open. A profile only restricts.

## 2. What exists today (file references are from the investigation)

| Piece | Where | Relevance |
|---|---|---|
| Navigation authority `approved_origins` / `any_public` / `owned_local_fixture`, `navigationAllows` | `packages/protocol/src/BrowserAutomation.ts` | The grant model. A profile does not replace it. |
| Per-task `allowedDomains` (host or `*.host`, no IP, port, path, scheme), `domainAllows`, cap `MAX_ALLOWED_DOMAINS` | same file, `browserAllowedDomains()` | The only trusted, host-set list already enforced on open, navigate and redirect. A profile reuses its entry syntax. |
| Origin rules that always refuse (non-http(s), credentials, loopback, `.local`, `.internal`, IP, single-label host) | `packages/protocol/src/AutomationExecution.ts` `automationOrigin` | A profile can never widen these. |
| `prepareBrowserAction` (open, navigate, redirect receipt), implicit `any_public` grant | `packages/sessions/src/services/BrowserAutomation.ts` | The one seam every origin decision passes through. |
| Native refusal enum (`InvalidRequest`, `Expired`, `UnsupportedTarget`), no domain list | `src-tauri/src/browser/automation_contract.rs` | The native layer also accepts bare IPv4 for `any_public`. The profile check stays in TypeScript. |
| Settings ladder: code default, type, agent, session, request; `agentLayerOf`, `narrowedAgentLayer`, `withLayerPermissions` | `packages/sessions/src/SettingsLadder.ts`, `Runtime.ts` | How an agent or type setting reaches a turn. Deny rules are unioned; a layer only narrows. |
| Agent `deny_commands`, `shell_profile` | `packages/core/src/agents/Definition.ts` | The closest precedent for a named profile on an agent. |
| Versioned documents (`document_versions`, `DocumentKind`) | storage, `VERSION_HISTORY_AND_PICKERS_PLAN` | Restore, diff and history for free. |
| Custom tool groups slice | `docs/TOOL_GROUPS.md`, host, storage, protocol, app, CLI | The template for the new collection. |

## 3. Contract

### 3.1 The profile

| Field | Rule |
|---|---|
| `id` | Slug of the name, stable across renames (`profile_id` on put replaces). |
| `name` | Trimmed, 1 to 80 characters, has a letter or digit, unique. |
| `description` | At most 300 characters. |
| `mode` | `allow_list` or `deny_list` (an `as const` enum, one home in core). |
| `patterns` | Host or `*.host` entries, the syntax of `allowedDomain`. Lowercase, de-duplicated, at most 200 entries, each at most 253 characters. No IP, port, path, scheme or bare `*`. `*.x` matches subdomains only, not the apex; list both to cover both. |
| `revision` | 12-hex content hash, as `agentRevision`. |

A profile is host-wide (no tenant column), like tool groups. Writes need the config admin scope. A profile never carries a consent grant, credentials or secrets.

### 3.2 Evaluation

Inputs: the page origin, and the resolved profile of the session (section 4).

1. The always-refused origin rules run first. A profile cannot change their outcome.
2. A matching **deny** pattern refuses. Deny wins over every grant, `approved_origins`, `any_public` and the implicit grant.
3. With an **allow_list** profile, an origin that matches no pattern is refused. With a **deny_list** profile or no profile, nothing else is refused by the profile.
4. Then the existing grant matching runs unchanged. A profile never grants consent: allowed means "may be opened", and the implicit grant still mints for any public origin the profile lets through.

Refusals use a new code `profile_refused` (wire, snake_case) in `BrowserRefusalCode`. The text names the profile and the rule ("origin not in the allow list of profile X", "origin is in the deny list of profile X") and what the person can do (change or detach the profile in Settings). It never says how to route around the rule.

### 3.3 Where it is enforced

In `prepareBrowserAction`, before grant matching, at all three points:

| Point | Check |
|---|---|
| `open` | the requested origin |
| `navigate` on an existing page | the target origin |
| the `opened` receipt (redirect) | the origin the page ended on; a failing receipt is not committed, as the task allowlist today |

A deny checked only at open would be bypassed by navigating, so all three are required. The idempotency `requestHash` includes the profile id and revision.

### 3.4 Trust

The resolved lists are host-set. They are not in any `browser_*` input schema, are never read from the model, a page, a skill or a tool result, and the tool descriptions and system prompt are not changed (evidence gate untouched). Login handoff pauses at a login wall and is not an origin gate; a resume never widens a profile.

## 4. Association and precedence

| Place | Field | Notes |
|---|---|---|
| Agent definition | optional `browser_profile: <name>` next to `shell_profile` | resolved by `agentLayerOf` into the agent layer |
| Session type settings | `config.agent.browser.profile` (a name) | the widest ceiling |
| Session settings | same field | overrides the type's name, as every session setting does |
| Request | none | a request cannot attach or loosen a profile |

Resolution of one session:

- The profile **name** is picked field by field along the ladder (session over agent over type), as any setting.
- The **effective restriction** is the combination of every layer that names a profile: deny patterns are the union; allow lists intersect (an origin must match every allow list that applies). So a session or agent can only narrow what the type's profile permits, matching `narrowedAgentLayer`.
- No profile at any layer: open to any public site. An absent allow list is not the same as an empty one: an empty allow list refuses everything and is shown with a warning in the editor.
- A name that no longer exists resolves to no restriction from that layer and surfaces a `missing` status warning in the settings UI and in the session's settings (as a missing skill reference). It does not block the turn. (Alternative, fail closed, is listed in section 9.)
- The resolved restriction and the profile revisions are recorded on the session's agent definition snapshot, so a session is reproducible.

## 5. Vertical slices

State and events: a profile has no lifecycle beyond exists or not. The editor is one reducer over a discriminated union (closed, new, editing, outdated draft on a changed event), as `ToolGroupEditor.ts`. The bus carries `browser_profiles.changed` (a fact, emitted in the same unit as the write); the app invalidates through the one `useBusInvalidation` map.

| # | Slice | Observable behaviour | Main files (template: tool groups) |
|---|---|---|---|
| 1 | Contract and storage | A profile can be put, listed, read and deleted through the protocol and the repository; rows version in `document_versions` with a `browser_profile` kind; `browser_profiles.changed` emitted once per real change | core words (mode enum, error codes, slug), sessions record and repository port, storage entity and repository, event type, protocol methods and wire errors, scopes, host methods and bindings, conformance cases, registry counts |
| 2 | Evaluation | With a profile attached, open, navigate and a redirect are refused or allowed as section 3.2 says; always-refused rules and deny-wins are table-tested | `packages/protocol/src/BrowserAutomation.ts` (`domainDenied`, shared pattern parser), `prepareBrowserAction`, `BrowserRefusalCode` `profile_refused`, `browserRefusalText` hint |
| 3 | Association | An agent field, a session type setting and a session override resolve through the ladder; the resolved restriction is in the snapshot; a missing name warns | `Definition.ts`, `SettingsLadder.ts` (`agentLayerOf`, narrowing), `Runtime.ts`, host wiring into the relay/tools |
| 4 | Settings UI | A Browser profiles tab: list, search, New, Edit, Delete, live preview of what a sample URL does; the editor is one reducer | `features/settings/BrowserProfile*.tsx`, `SettingsTabs.tsx`, `client/Query.ts`, `useBusInvalidation.ts`, demo backend, i18n |
| 5 | Pickers | An `EntityPicker` for the profile in the agent editor, the session type settings and the session settings; the session Browser consent dialog gets a "Load allow list into origins" action for `allow_list` profiles only | `features/automation/Consent.tsx`, agent editor, settings screens |
| 6 | CLI, docs, live proof | `agh browser-profiles ls/get/put/delete`; `docs/BROWSER_PROFILES.md` (how it works), `BROWSER.md` consent section, `PROTOCOL.md`, catalogue, event bus, storage docs; a live run on the real app: a deny profile refuses the named site and the agent says so, and with no profile a never-seen site opens | CLI commands and rows, docs, `scripts/BrowserLive.ts` scenarios |

Each slice ships with its tests and docs, and the spec status is updated as slices land.

## 6. Tests

- Evaluation: a table of (origin, profile mode, patterns, expected) including wildcard vs apex, case, a deny that matches a redirect target, deny over an `any_public` and an `approved_origins` grant, and the always-refused origins that an allow list tries to include (still refused).
- Association: a table of (type, agent, session profile names) to the effective restriction; intersection of allows and union of denies; a layer cannot widen; missing name.
- Storage and host: put, replace keeps `createdAt` and id on rename, name taken, delete of a missing id emits nothing, tenant visibility of the host-wide event.
- Protocol: registry counts (three new REST methods), conformance cases, public surface exports.
- App: the editor reducer table, bus refresh, demo backend, an empty-allow-list warning.
- Live: the deny and the open-by-default scenarios of slice 6.
- Guards: `bun run test:guards` (no stray wire literals, no duplicate helpers, no repeated step text); the evidence gate stays untouched.

## 7. Risks

| Risk | Answer |
|---|---|
| A deny bypassed by navigation or redirect | all three enforcement points, redirect receipt included |
| The native layer accepts IPs for `any_public` | the profile check and the always-refused rules stay in TypeScript, before the native call |
| An allow list taken as consent | evaluation order in 3.2; a profile never mints a grant |
| Profile text reaching the model | the lists are host-side only; the refusal text names the rule, not the whole list |
| Confusion between an absent and an empty allow list | two distinct states in the contract and the editor |
| A profile edited during a running session | the session keeps the revision recorded in its snapshot; a new turn resolves the current revision only if the agent or session setting is re-saved (see section 9, reproducibility) |
| Registry and docs counts drift | slice 1 updates `Registry.test.ts`, the catalogue and the docs in the same commit |

## 8. Out of scope

Per-path or per-query rules, content-type rules, rate limits, per-profile credentials or secrets, a managed (organisation) profile pushed from a server, and profile import and export. A path-level rule would need the page URL at every request and is a separate decision.

## 9. Decisions (the defaults chosen; change before slice 1)

| # | Decision | Default | Alternative |
|---|---|---|---|
| 1 | UI home | a Settings tab; the session consent dialog only loads from it | profiles inside the consent dialog (per session, not host-wide) |
| 2 | Deny lists and "load into consent" | load is offered for `allow_list` only; a deny list has no grant equivalent | a deny list also fills a grant's excluded list |
| 3 | Wildcards and caps | `*.host` allowed; 200 entries per profile (a grant keeps its 16) | exact hosts only, or a cap of 16 |
| 4 | Per-task `allowedDomains` | kept beside profiles, same syntax, both must pass | replace it by an anonymous inline profile |
| 5 | Agent reproducibility | the snapshot records the profile name and revision; a changed profile applies from the next save of the agent or session setting | the snapshot embeds the lists, or the latest revision always applies |
| 6 | Missing profile name | no restriction from that layer, with a visible warning | fail closed: refuse all browser use until fixed |
| 7 | Default when nothing is attached | open to any public site | a shipped conservative default profile |

## 10. Not decided here

Whether to ship a few starter profiles (for example a "news and docs only" allow list), and whether the browser tools should tell the model which profile is active so it can explain a refusal sooner. Both would change agent-visible text and need a benchmark report first (evidence gate).

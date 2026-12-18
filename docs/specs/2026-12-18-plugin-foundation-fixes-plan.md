# Plugin foundation fixes: the gaps that affect every plugin

Status: Built, 2026-12-18: steps f0 to f8 and f10 (f0 gate rule, f1 audit scope and `plugins.audit.list`, f2 capability rule, f3 revoke and cleanup, f4 list rows and enabled filter, f5 plugin events in the app, f6 trust from the source, f7 workspace link check, f8 investigation: stale expectations, no code change, see `reports/2026-12-18-combined-run-test-failures.md`, f10 docs). The follow-on rows are decisions only. It collects the gaps and bugs found by the five migration specs (script tools, browser tools, orchestrator review, dictation, the sample plugin) and by the final golden runs of the plugin capabilities work. Each step below is built before the migrations. The `file:line` references come from those specs and were not re-read one by one: each step starts by reading the code it names.

## Goal

Every plugin gets the same safe, complete seams. The fixes here are small and add-only where they can be. They come before the migrations, because each migration hits the same gaps.

## Gap register and what this plan does with each

| # | Gap | Disposition |
|---|---|---|
| 1 | A tripped hook breaker skips a gate, so a trust gate gives no verdict (`docs/HOOKS.md:140`) | **Built: f0** |
| 2 | `plugin.audit` has no scope row, so it falls to `events:read` (`packages/protocol/src/Scopes.ts:117-148`) | **Built: f1** |
| 3 | The audit trail has no app surface (`apps/agent-harness-app/src/features/events/invalidation/index.ts:48-49`) | **Built in part: f1** (a read method; no new screen) |
| 4 | `network`, `fs`, `native`, `mcp_servers` are promises only; no `isolation: worker` | **Decision only** (follow-on plan, see "Follow-on") |
| 5 | The host does not derive `marketplace` or `self_edited` trust | **Built: f6** |
| 6 | Implicit capabilities: a bundled plugin with no `capabilities` gets `turn_tools`; declaring any capability drops the implicit `contribute_*` set | **Built: f2** |
| 7 | Hook order: a built-in `block` hides a plugin `ask` | **Built: f0** (one test, one doc line; the behaviour stays) |
| 8 | The per-plugin hook budget (50 per turn) blocks a gate over the limit | **Built: f0** (the count covers matched calls only; documented) |
| 9 | A revoked grant does not stop tools already offered | **Built: f3** |
| 10 | Turn-tool cleanup has no timeout of its own (`PluginTurnTools.ts:105-120`) | **Built: f3** |
| 11 | The union reserves names, so a migration must switch at one point | **Built: f10** (documented rule; no code) |
| 12 | Plugins cannot give rows to `tools.list`, `skills.list` or `topic:browser` | **Built: f4** |
| 13 | A turn-tool factory cannot see the agent's `tools.enabled` list | **Built: f4** |
| 14 | No `plugin.<id>.<method>` seam for plugin methods and streams | **Decision only** |
| 15 | No plugin settings or settings pages | **Decision only** |
| 16 | A plugin cannot publish a core event type; a migration renames a wire event and the app does not map plugin events | **Built: f5** |
| 17 | No lookup for settings, links, jobs; no way to start a turn; no `delegates` registry | **Decision only** |
| 18 | `TurnServices` has no journal, relay or bus | **Decision only** (the browser migration adds its own narrow port) |
| 19 | The native bridge is request and response only | **Decision only** |
| 20 | Stale docs (`PLUGIN_CAPABILITIES.md` status line, `:90`, `:144`; `HOOKS.md:151`) | **Built: f10** |
| 21 | A guarded text from a plugin needs an evidence row; a plugin cannot add rows | **Built: f10** (documented rule) |
| 22 | The workspace link check says a new plugin package is "not linked" after `bun install` | **Built: f7** (the check compares real paths) |
| 23 | Tests that fail in the combined run and pass alone (`ui.contributions.list`, the method count) | **Built: f8** (cause: stale expectations, no code change) |

## What exists today

Read these before building: `docs/PLUGIN_CAPABILITIES.md`, `docs/HOOKS.md`, `docs/specs/2026-12-17-plugin-capabilities-plan.md`, `packages/kernel/src` (`Capabilities.ts`, `CapabilityCtx.ts`, `Hooks.ts`, `TurnTools.ts`, `Services.ts`, `Boot.ts`, `Trust.ts`, `PluginEvents.ts`), `packages/agent/src/hooks/Dispatcher.ts`, `packages/host/src` (`PluginHooks.ts`, `PluginTurnTools.ts`, `PluginGrants.ts`, `Host.ts`, `methods/Commands.ts`), `packages/protocol/src/Scopes.ts`, `packages/event-bus/src/Types.ts`, `scripts/EnsureWorkspace.ts`.

## Design

### f0: a tripped gate blocks, it does not skip (gaps 1, 7, 8)

A hook of a plugin that holds `hooks_gate` is a **gate**. Today the breaker disables a plugin's hooks after N consecutive failures and a disabled hook gives no verdict.

| Hook kind | Breaker state | Verdict |
|---|---|---|
| gate | closed (normal) | the hook's own verdict |
| gate | open (tripped) | `block`, reason names the plugin and says the gate is disabled (fail closed) |
| observer | closed | runs |
| observer | open | skipped, no verdict (an observer never decides) |

Transitions: closed to open after N consecutive failures or timeouts; open to closed only by a person re-enabling the plugin (as today). A stale event for a plugin that is already unmounted does nothing. The per-plugin budget (50 per turn) counts only the calls the hook's matcher matched, so a narrow gate is not starved. Add one doc line that a built-in `block` runs before a plugin `ask` and wins. Test: one table with the rows above, plus a call that both blocks (built-in) and asks (plugin).

### f1: audit scope and a read method (gaps 2, 3)

`eventTypeScope("plugin.audit")` returns a stricter scope than `events:read`: `config:admin`, the scope that reads grants. A guard test fails when an `EventType` named "audit" has no scope row. A new method `plugins.audit.list` (`config:admin`, a service caller allowed to read, never to write) returns the last N audit events (`{ plugin, capability, tier, kind, at }`, no payload). The app invalidation table lists `plugin.audit` as "read on demand" with a comment that points at the method. No new screen. Test: a scope table (`plugin.audit` needs `config:admin`, a plain `events:read` token is refused).

### f2: one rule for capabilities (gap 6)

| `capabilities` field | Effective declared set |
|---|---|
| absent | the legacy set: `contribute_*` only (no `turn_tools`, no `hooks_*`) |
| present | exactly the listed capabilities, nothing implicit |

A bundled plugin that omits the field logs one warning that names the plugin and the rule. Every bundled plugin that today relies on an implicit capability (check `packages/plugin-*` and `config/plugins.*.yaml`) gets an explicit `capabilities` list in the same step, so no behaviour changes. Test: a table over the two rows and one bundled plugin.

### f3: revoke mid-turn and cleanup time (gaps 9, 10)

A plugin turn tool checks its plugin's grant at each call. A revoked or expired `turn_tools` grant returns `capability_denied` from the next call of that turn, not only from the next turn. `PluggedRuntime.aclose` bounds each cleanup at 5 s and logs `plugin:<id>` on a timeout, so a hung cleanup cannot hold the end of the turn. Test: one test for the mid-turn revoke, one for a cleanup that never returns.

### f4: list rows and the enabled-tools filter (gaps 12, 13)

`ITurnToolsEntry` gets an add-only optional `list(query)`: `query` is `{ sessionId }` or `{ projectRoot }`; it returns plain rows `{ name, description, access, scope?, skill?, state? }`. The host builds the rows of every live entry that holds `turn_tools` for `tools.list`, and derives `linked_tools` for `skills.list` from the `skill` field. A throwing `list` returns no rows and logs, and never fails the call. The host filters the plugged tools by the agent's `tools.enabled` after the union, so a bound agent with a narrow list sees only its tools. The by-name `root.get("script-tools")` read stays until the script-tools migration removes it. Depends on f3. Test: rows from a fake entry appear in `tools.list`; a narrow `tools.enabled` hides the others.

### f5: plugin events reach the app (gap 16)

The app invalidation table maps the family `plugin.<id>.changed` to a refresh of the plugins list and the tool and skill lists. A guard keeps every `EventType` either mapped or listed as no-UI (the existing rule). The rename of a core event to a plugin event stays in the migration that needs it. Test: a table row for the pattern, and the existing EventType mapping test stays green.

### f6: trust from the source (gap 5)

The host tells the kernel where a plugin row came from: `marketplace` for rows made by the marketplace directory, `agent` for a plugin the agent wrote, `bundled` and `path` as today. `trustFromSource` already maps these. A path stays `user`. Depends on f2 (both touch the same kernel files). Test: a table of source to tier, and one refusal (a `marketplace` plugin asking for `native` is refused now).

### f7: the workspace link check (gap 22)

Find why `scripts/EnsureWorkspace.ts` reports a new package as "not linked" after `bun install` while `node_modules/@agent-harness/<pkg>` exists as a symlink (the link target may use a form such as `/c/...` that a Windows tool cannot resolve). Fix the check or the link, so a new plugin package passes. Test: the check on a fixture link.

### f8: tests that fail only in the combined run (gap 23)

Find the cause of `ui.contributions.list` (6 tests), the catalogue method count (`Expected 310, Received 316`) and the `V1Media` kinds test failing in the full run and passing alone. Likely causes: shared module state, a registry or service left mounted by an earlier test, or a count that was not updated. Time box: 40 minutes. Fix the pollution at its source if small; otherwise write the cause and the failing pair of files in the step report. Run only the suspect files, in pairs.

### f10: docs (gaps 11, 20, 21)

Fix the stale lines: the `PLUGIN_CAPABILITIES.md` status block, `:90` (`PluginGrants.denials()` does not exist; the trail is the audit event and `plugins.audit.list`), `:144` (the `isolation` field), and `HOOKS.md:151` (turn tools are built). Document: the capability rule (f2), the gate rule (f0), the revoke rule (f3), `list` and the enabled filter (f4), the plugin event pattern (f5), the name rule (a plugin tool never shadows a core tool, so a migration switches at one point and the parallel run is a test), and the evidence rule (a guarded text of a bundled plugin gets a row `<plugin>/<id>` in `tests/guards/evidence-gate.json` with a report; the file is on the never-list, so a person adds it). Add the doc page or the section to the docs index only if a new page is made.

## Follow-on (decision only, not built here)

| Gap | Recommended direction | Own plan |
|---|---|---|
| 4 `isolation: worker` | the worker RPC `ctx`, so a marketplace plugin may hold `network`, `fs`, `native` | the w9 spec |
| 14 plugin methods and streams | a `plugin.<id>.<method>` router with a declared scope, mounted from a registry | new |
| 15 plugin settings | a typed schema the host validates and renders; the ladder only narrows | new |
| 17 delegates and lookups | a `delegates` registry with a `delegate_options` capability; lookups for settings, links, jobs | the review migration plan |
| 18 `TurnServices` | no widening; a plugin that needs a journal or a bus gets a named, capability-gated port from the host | the browser migration plan |
| 19 native bridge | inbound events, custody that outlives a call, a lease grant | the bridge spec |

## Steps

Light mode: each step has one focused test. No whole-suite run. Prefix `f`.

| Step | Behaviour | Packages | Size | Depends on |
|---|---|---|---|---|
| f0 | A tripped gate blocks; budget counts matched calls; order doc line | `agent`, `kernel`, `host`, `docs` | S | none |
| f1 | `plugin.audit` scope row, guard, `plugins.audit.list` | `protocol`, `event-bus`, `host`, `app` | S | none |
| f2 | One capability rule and explicit lists for bundled plugins | `kernel`, `plugin-*`, `config` | M | none |
| f3 | Mid-turn revoke and bounded cleanup | `host`, `kernel` | S | none |
| f4 | `list` on turn-tool entries and the enabled-tools filter | `kernel`, `host` | M | f3 |
| f5 | The `plugin.<id>.changed` app mapping | `app` | S | none |
| f6 | The host derives `marketplace` and `self_edited` | `kernel`, `host` | M | f2 |
| f7 | The workspace link check passes for a new plugin package | `scripts` | S | none |
| f8 | Cause of the combined-run test failures | `tests` | M | none |
| f10 | Docs for all of the above | `docs` | S | f0 to f8 |

## Tests and guards

One focused table test per step, as in the Design section. The final gate is `bun run golden --tier=fast --only=G00-guards,G00-docs` only. No full suite. The step f8 runs only the suspect test files.

## Risks

1. f0 changes a safety path. A mistake could block every call of a gate. The table test covers the closed and open states.
2. f2 can change what a bundled plugin may do. Every bundled plugin is checked and given an explicit list.
3. f6 changes who is refused. Only a plugin that arrives from the marketplace or from the agent is affected.
4. f8 may find no small fix. The step then reports the cause and leaves the tests as they are.

## Out of scope

Everything in "Follow-on". The migrations themselves. A new audit screen.

## Open questions (recommended defaults)

1. Should `plugins.audit.list` also be an app screen? Default: no, a separate slice.
2. Should the 50-call budget be raised for gates? Default: no; count matched calls only.
3. Should a bundled plugin that omits `capabilities` be an error, not a warning? Default: a warning now, an error after the migrations.

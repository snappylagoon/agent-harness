# Plugin sample proof: one bundled plugin that uses hook, turn tool, event and data together

Status: Built (s0 to s8 and s10); s9 (live script and WebView2 run) written, not run; the how-it-works text moved to docs/PLUGIN_CAPABILITIES.md

This is step w10 of [the plugin capabilities plan](2026-12-17-plugin-capabilities-plan.md) (`2026-12-17-plugin-capabilities-plan.md:167`). Steps w0 to w7 are built. w10 is not built. The foundation fixes f0 to f8 and f10 are built and merged into `dev` ([the fixes plan](2026-12-18-plugin-foundation-fixes-plan.md)). This update re-read every `file:line` below on `dev` after those merges. Each build step still starts by reading the code it names.

What the foundation changed: f0 (an open breaker makes a plugin gate block, an observer is skipped, the budget counts matched calls), f1 (`plugin.audit` needs `config:admin`; `plugins.audit.list` reads five fields), f2 (one capability rule), f3 (revoke enforced at each call, cleanup cut at 5 s), f4 (`list(query)` on a turn-tools entry, the `tools.enabled` filter), f5 (`plugin.<id>.changed` refreshes the app), f6 (trust from the row source), f10 (stale docs fixed).

## Goal

Prove that the plugin seams work together in one place, with no risk to core.

One sample plugin, bundled, uses these seams at once:

1. A `post_tool_use` hook that works as a second secret scrubber.
2. A per-turn tool from the `turnTools` registry, with a `list` so the tool shows in `tools.list`.
3. Plugin events on `plugin.<id>.**`, sent through the events service: a fact event and a `changed` event that the app maps.
4. State in `ctx.data`.

A second small plugin proves the closed default: it holds only `hooks_observe`, so its use of another seam gets `capability_denied`.

The proof also shows safe mode, the kill switch, the revoke rule, the breaker rule and the audit.

The owner must be able to SEE it work. Section "What the demo shows" says how.

A plugin may add a scrubber. A plugin may never replace `builtin:secret_scrub`. That hook stays in core and runs last (`2026-12-17-plugin-capabilities-plan.md:169`; `docs/HOOKS.md:140`).

## What exists today

### Capabilities and grants
- The enum has `hooks_observe`, `hooks_gate`, `turn_tools`, `data`, `events_publish` and `events_subscribe` (`docs/PLUGIN_CAPABILITIES.md:11-22`). The parser is `parseCapability` in `packages/kernel/src/Capabilities.ts` (`docs/PLUGIN_CAPABILITIES.md:36`).
- The effective set is declared, allowed for the tier, and granted (`docs/PLUGIN_CAPABILITIES.md:59-67`). A bundled plugin is granted at once, for what it declares only (`:96`, `:115`).
- Capability rule (f2): `capabilities` absent gives `LEGACY_CAPABILITIES`, the six `contribute_*` names and nothing else. Present gives exactly the list. A bundled plugin with the field absent logs one warning (`packages/kernel/src/CapabilityCtx.ts:65-80`, `:135-150`; `docs/PLUGIN_CAPABILITIES.md:159-166`). `REGISTRY_CAPABILITY` maps `turnTools` to `turn_tools` (`CapabilityCtx.ts:54-62`).
- A use outside the effective set throws `capability_denied` (`AiErrorCode.CapabilityDenied`) and calls `onCapabilityDenied` (`docs/PLUGIN_CAPABILITIES.md:90`). The host wires it to the audit (`packages/host/src/Host.ts:1603`; `packages/host/src/PluginAudit.ts:65-73`).
- `plugins.list` shows `trust` and one `{ capability, state, enforced, needs_second }` entry per declared capability (`docs/PLUGIN_CAPABILITIES.md:109`). It has no `description` field.

### Hooks
- A plugin registers a hook with `registerHook(ctx, spec)` (`packages/kernel/src/Hooks.ts:21-35`). The id becomes `plugin:<row>:<id>`. A gate always fails closed. The timeout is at most 5000 ms (`Hooks.ts:6`, `:26-33`). The registry gate needs `hooks_gate` for a gate and `hooks_observe` or `hooks_gate` for an observer (`Hooks.ts:19`).
- `post_tool_use` is a `gate_modify` event. It runs after the redaction and before the result enters the context. The payload has `tool_name`, `tool_use_id`, `tool_input`, `tool_response` (`docs/HOOKS.md:32`). Only a gate may modify (`docs/HOOKS.md:13`, `:74`).
- Order: built-ins, then plugin hooks in install order. A built-in `block` runs before a plugin `ask` and wins (`docs/HOOKS.md:138`).
- A plugin `modified_output` makes the built-in gates run again on the changed payload, at most 3 times. `builtin:secret_scrub` runs last (`docs/HOOKS.md:140`; `packages/agent/src/hooks/Dispatcher.ts:106-108`, `:609-632`).
- `builtin:secret_scrub` is a `post_tool_use` gate on every tool. It returns `modified_output` with `[secret:detected:<kind>]` (`packages/host/src/BuiltinHooks.ts:303-311`; `docs/HOOKS.md:129`).
- Only the host mints a built-in. A `builtin:` prefix on a plugin id is replaced (`docs/HOOKS.md:137`). `tests/guards/BuiltinMint.test.ts` keeps `builtin: true` out of other packages (`docs/HOOKS.md:120`).
- Gate rule (f0): a plugin gate fails closed. A plugin `allow` counts as `defer`. The budget is 50 matched calls per turn; over it a gate blocks. After 5 failures in a row the breaker opens: a gate blocks with a reason that names the plugin, an observer is skipped (`docs/HOOKS.md:139-144`; `Dispatcher.ts:544-546`, `:724-727`, `:773-775`).
- Unmount, disable or reload removes the hooks. The global kill is `createHost({ pluginHooks: false })` (`docs/HOOKS.md:146-148`).

### Turn tools
- `registerTurnTools(ctx, { id, factory, list? })` needs `turn_tools`. `contribute_tools` does not suffice (`packages/kernel/src/TurnTools.ts:19-23`; `docs/PLUGIN_CAPABILITIES.md:123`).
- The factory gets `(session, services, signal)`. `TurnServices` has `sessionId`, `turnId?`, `signal` and `log` only (`packages/kernel/src/Services.ts:70-76`). The factory returns `{ tools, cleanup? }`. `tools` is a runtime with `tools(enabled)` and `invoke(call)` (`Services.ts:52-68`).
- `list(query)` is optional and add-only. `query` is `{ sessionId }` or `{ projectRoot }`. A row is `{ name, description, access, scope?, skill?, state? }` (`Services.ts:78-95`).
- The host runs the factories at each turn start, with a 2 s timeout (5 s maximum). A throw or a timeout offers nothing and does not fail the turn. A tool name that a core tool or an earlier plugin has is dropped (`packages/host/src/PluginTurnTools.ts:17-19`, `:115-118`, `:178-204`, `:210-246`).
- After the union, the host filters the plugged tools by the agent's `tools.enabled` (`PluginTurnTools.ts:112`). `tools.list` shows the `list` rows of each live `turn_tools` owner, never twice (`packages/host/src/methods/Commands.ts:495-509`, `:833-870`).
- Revoke rule (f3): each call checks the grant. After a revoke, an unmount or an expiry, the next call of the same turn returns `capability_denied` and does not reach the plugin runtime (`PluginTurnTools.ts:60-66`, `:135-139`, `:244`; test `tests/host/PluginTurnTools.test.ts:99`).
- Cleanup runs once at turn end, cancel and failure. Each cleanup and each close is bounded at 5 s (`PluginTurnTools.ts:21`, `:148-170`).
- `host.toolOwner(sessionId, toolName)` gives the plugin id (`Host.ts:1682`; `docs/PLUGIN_CAPABILITIES.md:131`).
- A fixture shows the shape of a runtime, a `list` and a hung cleanup: `tests/host/fixtures/TurnToolsRecorder.ts:1-45`.

### Events
- A plugin reaches the bus only through `ctx.pluginEvents` (`docs/PLUGIN_CAPABILITIES.md:149`). `events_publish` is unscoped. The plugin publishes `plugin.<own id>.**` only, with source `plugin:<id>` and the tenant stamped by the host (`:151`).
- The publish rules are `publishProblem` in `packages/kernel/src/PluginEvents.ts:24-43`: no wildcard, the type starts with `plugin.<id>.`, no empty segment, and a four-segment type ending in `create`, `update` or `delete` is a data wake and is refused.
- `events_subscribe:<topic>` takes one topic per grant (`docs/PLUGIN_CAPABILITIES.md:152`). Without the grant, `publish` and `subscribe` throw `capability_denied` (`PluginEvents.ts:79`, `:87`, `:94-96`).
- The host provides `ctx.pluginEvents` when no plugin did (`Host.ts:1785-1792`).
- App mapping (f5): `invalidatesOf("plugin.<id>.changed")` gives `PLUGIN_CHANGED_INVALIDATES`: the plugins list, the skills and every session's tools (`apps/agent-harness-app/src/features/events/useBusInvalidation.ts:35-49`; test table `tests/app/BusRefresh.test.ts:11`, `:55-56`).

### Data
- `ctx.data` is provided by the `data` plugin. A plugin gets a handle with `dataOf(ctx).collection(pluginName, manifest)` (`docs/PLUGIN_DATA.md:84-88`).
- The plain-data field `data` of `definePlugin` names the collections (`packages/kernel/src/Plugin.ts:9-13`). The kernel folds it into `data:<collection>`, `files` and `vectors` (`CapabilityCtx.ts:88-101`).
- Every write leaves a change event in the same transaction. `writeRecord` is the only writer of `plugin_records` and `plugin_events` (`docs/PLUGIN_DATA.md:100-102`).
- The model to copy is `packages/plugin-notes-data/src/Notes.ts:1-15` (it now lists `capabilities: []`) and `Manifest.ts`.

### Audit, safe mode, kill
- `PluginAudit.record` publishes a `plugin.audit` event after the change it describes. No update, no delete. The kinds are `grant_transition`, `capability_denied`, `sensitive_use`, `kill`, `safe_mode` (`packages/host/src/PluginAudit.ts:1-5`; `packages/event-bus/src/Types.ts:105`). The payload keys are in `docs/PLUGIN_CAPABILITIES.md:224-233`.
- The event needs `config:admin` (`packages/protocol/src/Scopes.ts:146`). `plugins.audit.list { limit? }` (`config:admin`) gives rows `{ plugin, capability, tier, kind, at }`, newest first, with no actor, no hash and no payload (`packages/host/src/methods/PluginAuditList.ts:15-49`; `docs/PLUGIN_CAPABILITIES.md:237`; test `tests/host/PluginAuditList.test.ts`).
- Safe mode: only bundled plugins mount. Another tier fails at start with `safe mode: only bundled plugins mount` (`packages/kernel/src/Boot.ts:902-905`; `packages/kernel/src/Kill.ts:6-10`, `:36`). It starts with `AGENT_HARNESS_SAFE_MODE=1` or `plugins.safe_mode.set` (`docs/PLUGIN_CAPABILITIES.md:241`).
- Kill: `plugins.kill { id }` drops the hooks, then the turn tools, then the services (`Kill.ts:13-24`; `Boot.ts:711-725`). The global flag refuses non-bundled plugins and does not touch bundled ones (`Boot.ts:685`, `:896-901`; `docs/PLUGIN_CAPABILITIES.md:245-253`).

### The existing proofs
- `packages/plugin-issue-gate` is the w7 proof: `capabilities: [PluginCapability.HooksGate]` and one `registerHook` call (`packages/plugin-issue-gate/src/IssueGate.ts:51-67`). A pure function holds the decision (`IssueGate.ts:20-49`). Its `package.json` exports `./IssueGate`.
- A bundled plugin has two registrations: `BUNDLED_MODULES` (`apps/agent-harness-api/src/Modules.ts:52`, `:54`, `:123`, `:125`) and `config/plugins.desktop.yaml` (`:20-22`, `:78-80`). The root `package.json` lists the package as a workspace dependency (`package.json:119`).
- The opt-in live proof pattern is `scripts/PluginDataLive.ts` (703 lines) with `runFake()` run by `tests/e2e/PluginDataLive.test.ts:1-21`. It prints `START` and `END` lines with seconds and `STALE: <step>` over a limit (`PluginDataLive.ts:1-45`). The WebView2 pattern is `tests/e2e/PluginData.webview2.ts:1-40`. The package script is `test:plugin-data-live` (`package.json:19`).
- The checklist shape of a plugin skill is `.claude/skills/agha-add-plugin-data/SKILL.md`.

### Gaps found while reading

| # | Gap | Status |
|---|---|---|
| 1 | No audit surface | CLOSED in part by f1. `plugins.audit.list` reads five fields. The demo reads the audit through it. It has no actor and no `code_hash`, so the payload-key checks read the bus (`events.read` with `config:admin`). No app screen: stays out of scope. |
| 2 | The audit event had no scope row | CLOSED by f1. `plugin.audit` needs `config:admin`. The live script uses an admin token. |
| 3 | Stale `PluginGrants.denials()` doc line | CLOSED by f10 (`docs/PLUGIN_CAPABILITIES.md:90`). This plan no longer edits it. |
| 4 | Implicit capability trap | CLOSED by f2. The sample and the probe still list `capabilities` explicitly. One fixture without the field proves the legacy rule (case X4). |
| 5 | The second scrubber sees scrubbed text | OPEN. The built-ins run first. The sample uses a pattern that core does not know. |
| 6 | A sample gate with no matcher spends the budget and meets an open breaker | OPEN (new, from f0). Both block every tool result. See Risks 2 and 3. |
| 7 | `plugins.list` has no description field | OPEN. The sample cannot label its row. |
| 8 | The golden fast tier is the one step `G00` (the whole offline suite), not one step per test | OPEN. See "Golden step". |

## Design

### Package

`packages/plugin-capability-sample`, npm name `@agent-harness/plugin-capability-sample`. It copies the layout of `packages/plugin-issue-gate` (`package.json` exports `./Sample` and `./Probe`, `src/`, `tsconfig.json`).

| Module | Plugin name and row id | Purpose |
|---|---|---|
| `src/Sample.ts` | `capability-sample` | Uses the seams with its grants. |
| `src/Probe.ts` | `capability-sample-probe` | Declares only `hooks_observe`. Tries the other seams and proves the denial. |

Pure files, importable by tests and by the live script: `src/Names.ts` (every id, type, name, the secret shape and its replacement text, one home for each string), `src/Scrub.ts` (`sampleScrub(text): { text, hits } | null`), `src/Manifest.ts` (`sampleNotesManifest()`, plain data) and `src/Tool.ts` (the tool spec, the pure `runSampleTool(input, store)` and `sampleToolRows()` for `list`). 
### Capabilities declared

`Sample.ts` declares, explicitly (f2: present means exactly this list):

```
capabilities: ["hooks_gate", "turn_tools", "events_publish", "events_subscribe:plugin.capability-sample.*"]
data: { collections: ["sample-notes"] }
```

The `data` field adds `data:sample-notes` (`CapabilityCtx.ts:88-93`). A scrubber needs `hooks_gate`: only a gate may modify (`docs/HOOKS.md:13`). No `contribute_tools`: the tool comes from the turn. A fixture proves that `contribute_tools` alone does not allow `registerTurnTools` (T8).

`Probe.ts` declares `capabilities: ["hooks_observe"]` and no `data` field.

Both are bundled, so the host grants them at once with `granted_by = bundled`. The approval path is proven by `tests/host/PluginGrants.test.ts`.

### Seam 1: the second scrubber (`post_tool_use`)

```ts
registerHook(ctx, { id: "acme_scrub", event: "post_tool_use", kind: "gate", handler })
```

No `matcher`: it covers every tool, like the core hook. The handler calls `sampleScrub(payload.tool_response)`. It returns `undefined` on no match. On a hit it returns `{ decision: "allow", reason, modified_output }` (as `BuiltinHooks.ts:307-310`). The handler never throws: a throw counts as a failure for the breaker.

The secret shape is `acme_tok_` followed by 16 or more letters and digits. Core does not know it (`docs/SECRETS.md:83`). The replacement is `[secret:plugin:capability-sample]`.

| # | Case | Expected |
|---|---|---|
| S1 | A result holds `acme_tok_AAAAAAAAAAAAAAAA` | The model reads `[secret:plugin:capability-sample]`. The token is gone. |
| S2 | A result holds an `acme_tok_` token and an AWS key id | Both gone. Core text for the key id, plugin text for the token. |
| S3 | A result holds neither | Unchanged. The plugin returns nothing. |
| S4 | The plugin is unmounted and a result holds an `acme_tok_` token | The token passes. The plugin was the only guard for that shape. |
| S5 | A hostile fixture returns a `modified_output` that re-inserts a core-detectable secret | `builtin:secret_scrub` runs again and removes it. |
| S6 | A plugin hook that throws (fixture) | The gate fails closed. The call is blocked. The reason names the plugin (`docs/HOOKS.md:141`). |
| S7 | The plugin registers `builtin:secret_scrub` | The id becomes `plugin:capability-sample:secret_scrub`. The core hook is unchanged. |
| S8 | The dispatcher lists the `post_tool_use` hooks | `builtin:secret_scrub` first, `plugin:capability-sample:acme_scrub` after. |
| S9 | The gate fails 5 times in a row, then a matched call comes (f0) | The breaker is open. The call is blocked. The reason names the plugin and says the gate is disabled. An observer of the probe is skipped and gives no verdict. |

The `hook.completed` record says how many hits and which kind. The plugin never puts the token in `reason`.

### Seam 2: the per-turn tool (`turnTools`)

```ts
registerTurnTools(ctx, { id: "notes", list, factory })
```

The factory returns a runtime with one tool, `sample_note`. It takes `{ text: string }`, stores one record in `sample-notes`, publishes one event and answers with the record id. Its `access` is `write`. The record scope is `session`, from `services.sessionId`; `sample-notes` lists scopes `["session", "user"]`.

`list` returns one row `{ name: "sample_note", description, access: "write", skill: null }`. It is pure. It needs no turn, so `tools.list` shows the tool before any turn runs (f4).

| # | Case | Expected |
|---|---|---|
| T1 | A turn starts | `sample_note` is in the tool union. `host.toolOwner(sessionId, "sample_note")` is `capability-sample`. |
| T2 | The model calls `sample_note` | One record exists in `sample-notes` with the session scope. The result holds the record id. |
| T3 | A tool result holds an `acme_tok_` token | The model reads the scrubbed text (S1 applies to plugin tools). The stored record keeps what the tool got (Open question 2). |
| T4 | A second plugin offers `sample_note` | It is dropped and logged as `plugin:<id>`. The first keeps the name. |
| T5 | The factory throws or takes over 2 s (fixture) | No tool for that turn. The turn does not fail. |
| T6 | The `turn_tools` grant is revoked between turns | The plugin remounts. The next turn does not offer `sample_note`. |
| T7 | The turn ends, is cancelled or fails | The cleanup ran once. A cleanup that never returns is cut at 5 s and logged as `plugin:capability-sample` (f3). |
| T8 | A fixture declares `contribute_tools` but not `turn_tools` | `registerTurnTools` throws `capability_denied`. |
| T9 | `tools.list` with no session (f4) | The row `sample_note` shows once, `enabled: true`. A core tool of the same name wins and the plugin row is not shown. |
| T10 | A session whose agent has `tools.enabled` without `sample_note` (f4) | `tools.list` shows it `enabled: false`. The turn does not offer it. A call is refused as an unknown tool. |
| T11 | The grant is revoked after the tool was listed, in the same turn (f3) | The next `invoke` returns `capability_denied`. The store holds no new record. The runtime was not reached. |

### Seam 3: the plugin events

Two types, both three segments (`rest.length` is 1, so the wake rule does not apply):

- `plugin.capability-sample.note_added`, sent by the tool, data `{ note_id, session_id }`. Ids only, never the note text (`docs/PLUGIN_CAPABILITIES.md:235`; `docs/SECRETS.md:85`).
- `plugin.capability-sample.changed`, data `{ reason }`. It is the f5 signal "my tools changed". The sample publishes it once at the end of `apply` and ignores a failure. The app maps it to a refresh of the plugins, skills and tools lists with no new code.

The plugin subscribes to its own `plugin.capability-sample.*` to prove the read path and logs a count. It reads no core topic (Open question 3).

| # | Case | Expected |
|---|---|---|
| E1 | The tool runs | One `plugin.capability-sample.note_added` event is on the bus, source `plugin:capability-sample`, tenant stamped by the host. |
| E2 | The event is read through `events.read` | Data has `note_id` and `session_id`, no note text. |
| E3 | The plugin publishes `plugin.other.x` (test-only variant) | Throws: the type must start with `plugin.capability-sample.`. |
| E4 | A type with a wildcard, or `plugin.capability-sample.notes.create` | Refused (`PluginEvents.ts:28-30`, `:39-41`). |
| E5 | No `events_publish` grant (probe) | `publish` throws `capability_denied`. |
| E6 | The write rolls back (quota error) | The tool publishes no event. It writes first, then publishes. |
| E7 | The subscriber gets the event | A frozen copy. A mutation does not change the bus copy. |
| E8 | A subscribe to `external.*` or `notification.*` | No event arrives. The deny list wins (`docs/PLUGIN_CAPABILITIES.md:153`). |
| E9 | The sample mounts (f5) | One `plugin.capability-sample.changed` event is on the bus. `invalidatesOf` of that type equals `PLUGIN_CHANGED_INVALIDATES`. `note_added` invalidates nothing. |

### Seam 4: `ctx.data`

```ts
const notes = await dataOf(ctx as Context).collection("capability-sample", sampleNotesManifest())
```

(as `Notes.ts:13`). The plugin injects `["hooks", "turnTools", "data"]`. Whether `pluginEvents` needs an inject key is Open question 5.

Manifest: tier `document`, scopes `["session", "user"]`, `schema_version: 1`, a small schema `{ text: string, scrubbed: boolean }`, `api: "none"` (rule 7 of `agha-add-plugin-data`), `limits.max_rows: 100`. The step confirms that `sample-notes` is a valid collection name.

One counter record `scrub-stats` in scope `user` counts hits (a number only). The hook writes it. This shows `ctx.data` from a hook.

| # | Case | Expected |
|---|---|---|
| D1 | The plugin mounts | `capability-sample/sample-notes` is `active` in the ledger. |
| D2 | The tool stores a note | The record has the session scope and the text. A change event `plugin.capability-sample.sample-notes.create` is written in the same transaction. |
| D3 | The hook scrubs a result | The counter goes up by the hits. The token is in no record. |
| D4 | No `data:sample-notes` grant (probe) | `collection(...)` throws `capability_denied`. |
| D5 | The host restarts | Records and counter remain. |
| D6 | The plugin unmounts | The data stays (`disabled`). Hook, tool and subscription go. |

The counter write is best effort and inside a try, so a failed write never counts as a gate failure (Risks 2).

### The denial path (`Probe.ts`)
`Probe.ts` is bundled and declares `capabilities: ["hooks_observe"]`. Its `apply`:

1. Registers an observer on `post_tool_use` (allowed).
2. Calls `registerTurnTools` in a `try`. Expects `capability_denied`.
3. Calls `ctx.pluginEvents.publish("plugin.capability-sample-probe.ping", {})` in a `try`. Expects `capability_denied`.
4. Calls `dataOf(ctx).collection(...)`. Expects `capability_denied`.
5. Registers a gate hook. Expects `capability_denied`.
6. Stores the error codes in a plain `probe.result`. The code is `AiErrorCode.CapabilityDenied`, never the literal.

Why bundled: a path row uses the loader, which differs in a bundle (`2026-12-17-plugin-capabilities-plan.md:183`). The default-closed rule for a non-bundled plugin is proven with a path fixture (K1, K6).

| # | Case | Expected |
|---|---|---|
| X1 | The probe mounts | `active`. The four refused calls threw `capability_denied`. |
| X2 | `plugins.list` | The probe shows trust `bundled` and one entry: `hooks_observe`, `granted`, enforced. No `turn_tools` entry. |
| X3 | The audit, read from the bus | Four `capability_denied` facts for the probe, each with `tier: "bundled"`, a non-empty `code_hash`, `actor: "capability-sample-probe"`. No fact holds a note, a token or an argument. |
| X3b | `plugins.audit.list` (f1) | The same four facts as five-field rows. A token with `events:read` and without `config:admin` is refused. |
| X4 | A bundled fixture with the `capabilities` field absent (f2) | One legacy warning. `registerTurnTools` throws `capability_denied`. The six `contribute_*` registrations work. |

### Safe mode and kill

| # | Case | Expected |
|---|---|---|
| K1 | `AGENT_HARNESS_SAFE_MODE=1` | Both sample plugins mount (bundled). A path-row copy (user tier) fails at start with `safe mode: only bundled plugins mount`. |
| K2 | `plugins.safe_mode.set { enabled: true }` | One `safe_mode` audit fact. It takes effect at the next start. |
| K3 | `plugins.kill { id: "capability-sample" }` | Hooks leave, then the turn tools (the next turn has no `sample_note`, `tools.list` no longer shows it), then the plugin unmounts. One `kill` fact. The row stays off at the next boot. |
| K4 | After K3, a result holds an `acme_tok_` token | It passes (as S4). |
| K5 | After K3, a result holds an AWS key id | Core still scrubs it. |
| K6 | `plugins.kill_all.set { enabled: true }` | The bundled sample keeps running. The path-row copy is refused with `capability_denied` and one audit fact. |
| K7 | A kill stage throws (fixture) | The next stage still runs. |
| K8 | A hook is in flight when the plugin unmounts | The late answer is dropped (`docs/HOOKS.md:146`). |

### Audit events the proof expects

First mount: one `grant_transition` (actor `bundled`) per declared capability of both plugins, and four `capability_denied` facts of the probe. K3 adds one `kill`. K2 adds one `safe_mode`. The test reads them from the bus (the `PluginAudit` `publish` dependency, as `tests/host/PluginAudit.test.ts:19-35`) and asserts that the payload keys are exactly the documented ones (`docs/PLUGIN_CAPABILITIES.md:224-233`). The live run reads `plugins.audit.list` for the owner view and `events.read` for the payload.

### What the demo shows

| Seam | What the owner sees | Where |
|---|---|---|
| Tool listed | `sample_note` in the tools list before any turn (f4). It goes after the kill. | Tools list in the app, `tools.list` |
| Tool call | The call and its result show like any tool. | Chat |
| Scrubbed output | The result shows `[secret:plugin:capability-sample]`. | Chat, tool result |
| Hook record | `hook.started` and `hook.completed` for `plugin:capability-sample:acme_scrub`. | Trace view |
| Grants | The Plugins tab row of the sample shows `granted` per capability. The probe row shows only `hooks_observe`. | Settings, Plugins (`PluginsTab.tsx`) |
| Refresh | The Plugins tab and the tools list refresh by themselves after `plugin.capability-sample.changed` (f5). | App |
| Event | Type `plugin.capability-sample.note_added` through `events.read`. | Script output |
| Data | The note record, read only. | Script output |
| Audit | The five-field rows of `plugins.audit.list`, and the payload through `events.read`. | Script output |
| Breaker | After the gate fails 5 times, a call is blocked with a reason that names the plugin. | Fake test, script output |
| Kill | After `plugins.kill`, the row is off and the next turn has no `sample_note`. | Plugins tab, chat |

The audit has no app screen. The owner reads it in the script output. The proof adds no screen (Open question 1). The Plugins row has no description field (Gap 7): the sample text goes in the tool description.

## Steps
Prefix `s`. Each step is one observable behaviour with one focused test. No step runs the whole suite.

| Step | Behaviour | Packages | Test | Size | Depends on |
|---|---|---|---|---|---|
| s0 | Pure core and package skeleton: `Names.ts`, `Scrub.ts`, `Manifest.ts`, `Tool.ts` (spec, `runSampleTool`, `sampleToolRows`). Nothing mounts. | `plugin-capability-sample` | Table test of `sampleScrub`; manifest parses with `parsePluginCollection`; rows shape | S | none |
| s1 | The second scrubber and the breaker rule: `Sample.ts` registers `acme_scrub` (S1 to S9). | `plugin-capability-sample` | `tests/host/CapabilitySampleHook.test.ts`, one table S1 to S9 | M | s0 |
| s2 | State: collection and counter (D1, D3, D5, D6). | `plugin-capability-sample` | Extends `CapabilitySampleHook.test.ts` on a temp libSQL file, as `tests/plugin-data/NotesExample.test.ts` | S | s1 |
| s3 | The turn tool with `list`, the enabled filter and the revoke rule (T1 to T11, D2). | `plugin-capability-sample` | `tests/host/CapabilitySampleTool.test.ts`, one table, `pluginTurnTools` as `tests/host/PluginTurnTools.test.ts:18-33` | M | s2 |
| s4 | The two events and the app mapping (E1 to E9). | `plugin-capability-sample` | `tests/host/CapabilitySampleEvents.test.ts` (publish table, rollback, frozen copy) and `tests/app/CapabilitySampleRefresh.test.ts` (E9, one row) | M | s3 |
| s5 | The probe and the denial path (X1 to X4, D4, E5, T8). | `plugin-capability-sample` | `tests/host/CapabilitySampleProbe.test.ts` | S | s1 |
| s6 | Kill and safe mode (K1 to K8) with a path-row fixture. | `plugin-capability-sample` (fixtures) | `tests/host/CapabilitySampleKill.test.ts` | M | s3, s5 |
| s7 | Register in the packaged config: `BUNDLED_MODULES` rows, two rows in `config/plugins.desktop.yaml` (`enabled: false`), the workspace dependency. | `apps/agent-harness-api`, `config`, `package.json` | `BundleGuards.test.ts` and one mount check | S | s6 |
| s8 | The fake e2e: `runFake()` of `scripts/CapabilitySampleLive.ts` (live part stubbed). | `scripts`, `tests/e2e` | `tests/e2e/CapabilitySampleLive.test.ts` | M | s7 |
| s9 | The live script and the WebView2 spec. Written, NOT run. | `scripts`, `tests/e2e`, `docs/WEBVIEW2_TESTS.md` | none by agents | M | s8 |
| s10 | The skill `agha-add-plugin-hook` and the doc edits. | `.claude/skills`, `docs`, `CHANGELOG.md` | `bun run docs:check` | S | s8 |

Order: s0, s1, s2, s3, then s4 and s5 in parallel, s6, s7, s8, then s9 and s10. s1 is the first step with a user-visible result. Nothing in s0 to s6 touches core.

## Tests and guards

### Fast tier (tables)
The tests in s1 to s6 are table-driven, one behaviour per row. They reuse the worlds: `bootHarness` with `baseUrl` and `reload.cacheDir` (`tests/host/PluginTurnTools.test.ts:18-33`), the audit world of `tests/host/PluginAudit.test.ts:19-35`, the hook world of `tests/host/PluginHooks.test.ts:1-40`. They add no BDD step text.

Not repeated here, already proven: dispatcher order, budget count, breaker threshold, grant reducer, `mayPluginReceive`, the f2 capability rule (`tests/kernel/CapabilityRule.test.ts`), `plugins.audit.list` (`tests/host/PluginAuditList.test.ts`), the scope table (`tests/protocol/EventScopes.test.ts`). The sample proves that it uses them.

### Guards

| Guard | What it keeps true |
|---|---|
| `tests/guards/BuiltinMint.test.ts` | No `builtin:` id and no `builtin: true` in the sample. |
| `tests/guards/BundleGuards.test.ts` | No `import.meta.dir`, no stray worker. |
| `tests/guards/PluginAuditWritePath.test.ts` | The sample never writes the audit. |
| `tests/guards/PluginEventsOnlyService.test.ts` | The bus is reached only through `ctx.pluginEvents`. |
| `tests/guards/PluginWritePath.test.ts` | Data is written only through the collection handle. |
| `bun run test:guards` (ratchet) | The sample writes no wire literal outside `Names.ts`. It uses `AiErrorCode.CapabilityDenied`, `PluginCapability.*`, `PluginAuditKind.*`. |

### Fake mode in `tests/e2e`
`tests/e2e/CapabilitySampleLive.test.ts` runs `runFake()` of `scripts/CapabilitySampleLive.ts`, as `PluginDataLive.test.ts:1-21` does. It starts a real server on a free port with the scripted fake provider, a temp libSQL file and an admin token. Turn 1 calls `sample_note` with a fake `acme_tok_` token and an AWS-shaped id built at run time.

| Step | Fact |
|---|---|
| 1 | `plugins.list`: both plugins `active`, trust `bundled`, expected capability entries (X2). `tools.list` shows `sample_note` (T9). |
| 2 | The tool result in the turn context has `[secret:plugin:capability-sample]` and `[secret:detected:aws_access_key_id]` and neither raw value (S1, S2). |
| 3 | One record in the session scope. The counter shows the hits (D2, D3). |
| 4 | `events.read` has one `note_added` event and one `changed` event (E1, E2, E9). |
| 5 | `plugins.audit.list` and `events.read` have the four probe refusals and the grants (X3, X3b). |
| 6 | `plugins.kill { id }`, then a second turn: no `sample_note`, the token passes, the AWS id is still scrubbed, one `kill` fact (K3 to K5). |
| 7 | A restart with `AGENT_HARNESS_SAFE_MODE=1`: both plugins `active` (K1). |

Each step prints `START` and `END` with seconds and `STALE: <step>` over its limit. It stops by pid and removes the temp folder.

### Golden step
The golden fast tier is one step, `G00`, that runs guards, docs, typecheck and the offline suites (`docs/GOLDEN.md:14`; `scripts/golden/Steps.ts:28`). The new tests run inside it. A separate `G65` is not needed for the fast tier. G62 is a live step, not a fast one. The golden manifest is a protected path (`docs/HOOKS.md:128`), so a person decides whether to add a step (Open question 7). The app tier already starts the sidecar with `config/plugins.desktop.yaml` (G50, G51: `docs/GOLDEN.md:15`). With the rows at `enabled: false` it does not run the sample.

### Live script and WebView2 spec (s9, written, not run)

`scripts/CapabilitySampleLive.ts` follows `scripts/PluginDataLive.ts`: usage header `[--fake] [--shots <dir>] [--model <provider:offering>]`; live mode checks `aws sts get-caller-identity --profile root-dev`, exits 2 when invalid and never runs `aws sso login`; builds the standalone host (`scripts/BuildSidecar.ts`); at most about 4 agent turns; stops only what it started, by pid; reads facts from the wire or a read-only database; prints `SKIP` with a reason and `STALE: <step>` over a limit. Opt-in, no golden tier; only `--fake` has a test. Add `test:capability-sample-live` to `package.json` next to `test:plugin-data-live` (`package.json:19`).

`tests/e2e/CapabilitySample.webview2.ts` follows `tests/e2e/PluginData.webview2.ts:1-40`. The CDP attach is refused in a normal build, so it may not run. It prints `PENDING` (exit 0) off Windows, without the managed build or without an AWS login. It checks both rows in Settings, Plugins, sends a prompt that calls `sample_note` with a fake token, checks the scrubbed text and the `hook.completed` line, reads the database read only, turns the row off and repeats, and prints `SKIP` for checks that need a private route. A step over 10 minutes prints `STALE`. The row goes into `docs/WEBVIEW2_TESTS.md`. No agent runs either one.

## The skill: `agha-add-plugin-hook`

Folder `.claude/skills/agha-add-plugin-hook/SKILL.md`, in the style of `agha-add-plugin-data`. Written in s10. It says: read `docs/PLUGIN_CAPABILITIES.md` and `docs/HOOKS.md` first; copy `packages/plugin-capability-sample` and `packages/plugin-issue-gate`. Its numbered rules cover: explicit `capabilities` (f2); observe versus gate; a pure decision function and a handler that never throws; the hook limits (2 s, 5 s, 50 matched calls, breaker, fail closed); no secret in `reason`; read-only `call.lookups`; turn tools with `list`, a grant check at each call and a 5 s cleanup; the evidence gate for tool text; events (`plugin.<own id>.**`, no wake shape, publish after commit, `plugin.<id>.changed`); data (`agha-add-plugin-data`); constants, never wire literals; the never-list (`docs/PLUGIN_CAPABILITIES.md:198-210`); registration (`BUNDLED_MODULES`, yaml, root `package.json`, `bundle-safety`); one table test per rule; checks. `.claude/skills` is not in `PROTECTED_PATHS` (`docs/HOOKS.md:128`). The owner reviews the text (Open question 6).

## Packaged-app risks
Read `docs/BUNDLE_CONTRACT.md` and the `bundle-safety` skill first.

1. Each module needs a row in `Modules.ts` (import list near `:52-54`, map near `:123-125`) and in `config/plugins.desktop.yaml`. A missing row means "not mounted" in the app.
2. `package.json` exports `./Sample` and `./Probe`, like `./IssueGate`.
3. Options are plain data. Keep `@agent-harness/*` external: import `kernel`, `plugin-data` and `core` by package name (`docs/PLUGINS.md:7-10`).
4. No `import.meta.dir`, `__dirname`, child process or worker. libSQL only in the app (`docs/PLUGIN_DATA.md:96`).
5. G50 and G51 start the compiled sidecar with the shipped file. With the rows off they do not run the sample. The live script builds the standalone host as `scripts/BundledGrepProof.ts` does.

## Docs to update (step s10)
- `docs/PLUGIN_CAPABILITIES.md`: new section "Proof: the capability sample (w10)" after "Proof: issue-gate (w7)" (`:255-257`); status block (`:3`, `:265`): w10 built. The `:90` line is already fixed.
- `docs/HOOKS.md`: one line in "Plugin hooks" about `plugin:capability-sample:acme_scrub`. Line `:151` is already fixed.
- `docs/PLUGINS.md`, `docs/PLUGIN_DATA.md`, `docs/SECRETS.md`, `docs/EVENT_BUS.md`: one line each that names the sample as an example.
- `docs/WEBVIEW2_TESTS.md`: a row for the new spec. `CHANGELOG.md`: one entry.
- `docs/specs/2026-12-17-plugin-capabilities-plan.md`: status line, w10 built. This file: status "Built", how-it-works text moved to `docs/PLUGIN_CAPABILITIES.md`.
- The owner edits `docs/README.md` and `docs/specs/README.md`. Agents do not.

Run `bun run docs:check` after the doc changes.

## Risks
1. **Shipped code.** Rows are off by default (Open question 4).
2. **A gate with no matcher blocks every tool result when the budget or the breaker trips (f0).** After 50 matched calls in a turn, or 5 failures in a row, it blocks. The handler never throws and the counter write is best effort inside a try. S9 shows the block on purpose. The step may narrow the matcher if a demo reaches 50 calls.
3. **A hook that writes data can time out.** The 2 s limit fails closed. s2 tests a slow store.
4. **Evidence gate.** A bundled plugin's guarded text needs a row `<plugin>/<id>` and a report (`2026-12-17-plugin-capabilities-plan.md:116`; `docs/PLUGIN_CAPABILITIES.md:196`). The file is on the never-list: a person adds it. Rows off means no row now.
5. **A wrong test, not a wrong design, could hide a weak scrubber.** S5 must use a real core-detectable secret.
6. **Secrets in the sample.** Tokens are fake: `acme_tok_` plus a fixed string. Build an AWS-shaped id at run time, never as a committed literal.
7. **A grant is a control, not a sandbox** (`2026-12-17-plugin-capabilities-plan.md:188`). **Audit visibility:** the method gives five fields; the demo says where to read the payload.

## Out of scope

An audit screen or ask UI; `network`, `fs`, `native`, `secrets`, `mcp_servers` use (not enforced); `replace_seam`, `replace_prompt`, worker isolation (w9), the native bridge (w8); a marketplace or `self_edited` copy except the path-row fixture (the host code that builds such a row does not exist, `docs/PLUGIN_CAPABILITIES.md:111`); any change to core hooks, the dispatcher or `builtin:secret_scrub`; a public API for the sample data; a golden manifest change.

## Open questions (recommended defaults)
1. Add a read-only audit list to the Plugins tab? Default: no, a separate slice.
2. Scrub the stored record or only the result? Default: only the result (`docs/SECRETS.md:85`).
3. Subscribe to a core topic? Default: no. Own topic only.
4. On by default in `config/plugins.desktop.yaml`? Default: no. Rows `enabled: false`; tests and the live script turn them on.
5. Does a plugin inject a key for `ctx.pluginEvents`? Default: s4 reads `Host.ts:1785-1792` and `tests/host/PluginEvents.test.ts` and copies them. If `apply` runs before the service exists, publish `changed` from the first tool call instead.
6. Can an agent write `.claude/skills/`? Default: yes; the owner reviews the text.
7. A golden step for the sample? Default: no. The tests run inside `G00`.
8. One package or two? Default: one package, two modules.

## Scope for the implementation swarm

### Build now: s0 to s8 and s10

s9 is written but NOT run: the live script and the WebView2 run need an AWS login and the managed app. Agents write s9 only if the owner asks; they never run it.

Defer: s9 execution, any golden step, the audit screen, a default-on row, the `agha-add-plugin-hook` text review by the owner, and everything in "Out of scope".

### Files each step owns
Steps own disjoint files. Only one step may edit a shared file. Parallel agents (s4 with s5) must not touch another step's file.

| Step | Owns (creates) |
|---|---|
| s0 | `packages/plugin-capability-sample/{package.json,tsconfig.json,src/index.ts,src/Names.ts,src/Scrub.ts,src/Manifest.ts,src/Tool.ts}`, `tests/plugin-capability-sample/Pure.test.ts` |
| s1 | `src/Sample.ts` (hook part), `tests/host/CapabilitySampleHook.test.ts` |
| s2 | the data part of `src/Sample.ts`; the data table in `CapabilitySampleHook.test.ts` |
| s3 | the tool part of `src/Sample.ts`, `tests/host/CapabilitySampleTool.test.ts` |
| s4 | the event part of `src/Sample.ts`, `tests/host/CapabilitySampleEvents.test.ts`, `tests/app/CapabilitySampleRefresh.test.ts` |
| s5 | `src/Probe.ts`, `tests/host/CapabilitySampleProbe.test.ts`, `tests/host/fixtures/CapabilitySampleLegacy.ts` |
| s6 | `tests/host/CapabilitySampleKill.test.ts`, `tests/host/fixtures/CapabilitySamplePath.ts` |
| s7 | `apps/agent-harness-api/src/Modules.ts`, `config/plugins.desktop.yaml`, the `@agent-harness/plugin-capability-sample` line in the root `package.json` |
| s8 | `scripts/CapabilitySampleLive.ts` (fake part), `tests/e2e/CapabilitySampleLive.test.ts` |
| s10 | `.claude/skills/agha-add-plugin-hook/SKILL.md`, the docs of "Docs to update", `CHANGELOG.md` |

Shared files, one editor each: `src/Sample.ts` is edited by s1, s2, s3, s4 in that order, never in parallel (s4 runs after s3 and s5 touches `Probe.ts` only). `Modules.ts`, `config/plugins.desktop.yaml` and the root `package.json` are edited by s7 only. The docs pages and `CHANGELOG.md` are edited by s10 only. Nobody edits `docs/specs/README.md`, `docs/README.md`, `tests/golden/**`, `tests/guards/**`, `scripts/Golden.ts` or `.github/`.

### Minimal tests

One focused test file per step, run alone with `bun test <file>`: s0 `tests/plugin-capability-sample/Pure.test.ts`; s1 to s6 the files named above; s7 `bun test tests/guards/BundleGuards.test.ts`; s8 `tests/e2e/CapabilitySampleLive.test.ts`; s10 `bun run docs:check`. The final check is `bun run test:guards` and `bun run docs:check`. No full suite, no `bun run golden` beyond `--only=G00-guards,G00-docs` if asked.

### What a verifier checks by grep
- `capabilities:` is present in `Sample.ts` and `Probe.ts`, with the four sample entries and `hooks_observe` only.
- `registerHook(`, `registerTurnTools(` and `list:` appear in `Sample.ts`; `registerTurnTools(` appears in `Probe.ts` inside a `try`.
- No `builtin:` and no `builtin: true` in `packages/plugin-capability-sample`.
- No literal `"capability_denied"`, `plugin.audit`, `acme_tok_` or `plugin.capability-sample` outside `Names.ts` and tests.
- `plugin.capability-sample.changed` is published once in `Sample.ts`; `invalidatesOf` is asserted in `tests/app/CapabilitySampleRefresh.test.ts`.
- `Modules.ts` and `config/plugins.desktop.yaml` each name `plugin-capability-sample/Sample` and `/Probe`; both yaml rows have `enabled: false`.
- No `import.meta.dir`, `__dirname`, `Bun.spawn` or `new Worker` in the package.
- Each new test file has one table per rule and no `.skip`.
- `git diff --stat` touches no path under "Nobody edits".

# Plugin sample proof: one bundled plugin that uses hook, turn tool, event and data together

Status: Proposed, 2026-12-18 (nothing built)

This is step w10 of [the plugin capabilities plan](2026-12-17-plugin-capabilities-plan.md) (`2026-12-17-plugin-capabilities-plan.md:167`). Steps w0 to w7 are built (`docs/PLUGIN_CAPABILITIES.md:3`, `:217-223`). w10 was not built. Every `file:line` below was read on `dev` at the time of writing. Each build step starts by reading the code it names again.

## Goal

Prove that the plugin seams work together in one place, with no risk to core.

One sample plugin, bundled, uses four seams at once:

1. A `post_tool_use` hook that works as a second secret scrubber.
2. A per-turn tool from the `turnTools` registry.
3. A plugin event on `plugin.<id>.**`, sent through the events service.
4. State in `ctx.data`.

A second small plugin proves the closed default: it holds no grant, so its use of a seam gets `capability_denied`.

The proof also shows safe mode, the kill switch and the audit events.

The owner must be able to SEE it work. Section "What the demo shows" says how.

A plugin may add a scrubber. A plugin may never replace `builtin:secret_scrub`. That hook stays in core and runs last (`docs/PLUGIN_CAPABILITIES.md` plan line `2026-12-17-plugin-capabilities-plan.md:169`; `docs/HOOKS.md:140`).

## What exists today

### Capabilities and grants

- The enum has `hooks_observe`, `hooks_gate`, `turn_tools`, `data`, `events_publish` and `events_subscribe` (`docs/PLUGIN_CAPABILITIES.md:11-22`). The parser is `parseCapability` in `packages/kernel/src/Capabilities.ts` (`docs/PLUGIN_CAPABILITIES.md:36`).
- The effective set is declared, allowed for the tier, and granted (`docs/PLUGIN_CAPABILITIES.md:59-67`).
- A bundled plugin is granted automatically, but only for what it declares (`docs/PLUGIN_CAPABILITIES.md:115`).
- Trap: a bundled plugin with no `capabilities` field is treated as declaring every `contribute_*` capability. `CONTRIBUTE` is built from `REGISTRY_CAPABILITY`, which includes `turn_tools` (`packages/kernel/src/CapabilityCtx.ts:53-64`, `:119-127`). So a bundled plugin that wants to be denied must set `capabilities` explicitly.
- A use outside the effective set throws `capability_denied` (`AiErrorCode.CapabilityDenied`) and calls `onCapabilityDenied` (`docs/PLUGIN_CAPABILITIES.md:90`). The host wires that call to the audit (`packages/host/src/Host.ts:1600`, `packages/host/src/PluginAudit.ts:71-73`).
- `plugins.list` shows `trust` and one `{ capability, state, enforced, needs_second }` entry per declared capability (`docs/PLUGIN_CAPABILITIES.md:109`).

### Hooks

- A plugin registers a hook with `registerHook(ctx, spec)` (`packages/kernel/src/Hooks.ts:21-35`). The id becomes `plugin:<row>:<id>`. A gate always fails closed. The timeout is at most 5000 ms (`Hooks.ts:6`, `:26-33`).
- The registry gate needs `hooks_gate` for a gate and `hooks_observe` or `hooks_gate` for an observer (`packages/kernel/src/Hooks.ts:19`).
- `post_tool_use` is a `gate_modify` event. It runs after the redaction and before the result enters the context. Its payload has `tool_name`, `tool_use_id`, `tool_input`, `tool_response` (`docs/HOOKS.md:32`).
- Order: built-ins, then plugin hooks in install order (`docs/HOOKS.md:138`).
- When a plugin modifies the output, the built-in gates run again on the changed payload, at most 3 times. `builtin:secret_scrub` runs last on the final output (`docs/HOOKS.md:140`; `packages/agent/src/hooks/Dispatcher.ts:109`, `:598-622`).
- `builtin:secret_scrub` is a `post_tool_use` gate on every tool. It returns `modified_output` with `[secret:detected:<kind>]` (`packages/host/src/BuiltinHooks.ts:304-311`; `docs/HOOKS.md:129`).
- Only the host mints a built-in. A plugin id with a `builtin:` prefix gets the prefix replaced (`docs/HOOKS.md:137`). `tests/guards/BuiltinMint.test.ts` keeps `builtin: true` and `builtin:` ids out of other packages (`docs/HOOKS.md:120`).
- A plugin gate fails closed. A plugin `allow` counts as `defer`. Budget: 50 invocations per turn. A breaker disables the hooks after 5 failures in a row (`docs/HOOKS.md:139-144`).
- Unmount, disable or reload removes the hooks. The global kill is `createHost({ pluginHooks: false })` (`docs/HOOKS.md:146-148`).

### Turn tools

- `registerTurnTools(ctx, { id, factory })` needs `turn_tools`. `contribute_tools` does not suffice (`packages/kernel/src/TurnTools.ts:19-23`; `docs/PLUGIN_CAPABILITIES.md:123`).
- The factory gets `(session, services, signal)`. `TurnServices` has `sessionId`, `turnId`, `signal` and `log` only (`packages/kernel/src/Services.ts:70-76`).
- The factory returns `{ tools, cleanup? }`. `tools` is a runtime with `tools(enabled)` and `invoke(call)` (`Services.ts:54-68`).
- The host runs the factories at each turn start, with a 2 s timeout (5 s maximum). A throw or a timeout offers nothing and does not fail the turn. A tool name that a core tool or an earlier plugin already has is dropped (`packages/host/src/PluginTurnTools.ts:15-17`, `:64-88`; `docs/PLUGIN_CAPABILITIES.md:127-130`).
- `host.toolOwner(sessionId, toolName)` gives the plugin id (`docs/PLUGIN_CAPABILITIES.md:131`).
- Cleanup runs once at turn end, cancel and failure (`PluginTurnTools.ts:105-120`).
- A test fixture shows the shape of a runtime and of a tool spec: `tests/host/fixtures/TurnToolsRecorder.ts:1-30`.

### Events

- A plugin reaches the bus only through `ctx.pluginEvents` (`docs/PLUGIN_CAPABILITIES.md:148`). `events_publish` is unscoped. The plugin publishes `plugin.<own id>.**` only, with source `plugin:<id>` and the tenant stamped by the host (`docs/PLUGIN_CAPABILITIES.md:150`).
- The publish rules are `publishProblem` in `packages/kernel/src/PluginEvents.ts:25-47`: no wildcard, the type must start with `plugin.<id>.`, no empty segment, and a four-segment type ending in `create`, `update` or `delete` is a data wake and is refused.
- `events_subscribe:<topic>` takes one topic per grant (`docs/PLUGIN_CAPABILITIES.md:151`).
- Without a grant, `publish` and `subscribe` throw `capability_denied` (`packages/kernel/src/PluginEvents.ts:80-82`).

### Data

- `ctx.data` is provided by the `data` plugin. A plugin gets a handle with `dataOf(ctx).collection(pluginName, manifest)` (`docs/PLUGIN_DATA.md:84-88`).
- The plugin declares what it uses in the plain-data field `data` of `definePlugin` (`packages/kernel/src/Plugin.ts:9-13`). The kernel folds it into `data:<collection>`, `files` and `vectors` (`packages/kernel/src/CapabilityCtx.ts:73-85`).
- Every write leaves a change event in the same transaction. `writeRecord` is the only writer of `plugin_records` and `plugin_events` (`docs/PLUGIN_DATA.md:100-102`).
- The model to copy is `packages/plugin-notes-data/src/Notes.ts:9-15` (the plugin) and `Manifest.ts` (a pure `notesManifest`).

### Audit, safe mode, kill

- `PluginAudit.record` publishes a `plugin.audit` event after the change it describes. It has no update and no delete. The kinds are `grant_transition`, `capability_denied`, `sensitive_use`, `kill`, `safe_mode` (`packages/host/src/PluginAudit.ts:1-8`; `packages/event-bus/src/Types.ts:105`). The payload has `kind`, `plugin`, `capability`, `tier`, `code_hash`, `actor`, `at` (`docs/PLUGIN_CAPABILITIES.md:182-191`).
- Safe mode: only bundled plugins mount. Any other tier fails at start with the reason `safe mode: only bundled plugins mount` (`packages/kernel/src/Boot.ts:889-892`; `packages/kernel/src/Kill.ts:7-12`, `:42`). It starts with `AGENT_HARNESS_SAFE_MODE=1` or `plugins.safe_mode.set` (`docs/PLUGIN_CAPABILITIES.md:197`).
- Kill: `plugins.kill { id }` drops the hooks, then the turn tools, then the services. The global flag refuses non-bundled plugins and does not touch bundled ones (`docs/PLUGIN_CAPABILITIES.md:201-209`; `packages/kernel/src/Kill.ts:14-23`; `packages/kernel/src/Boot.ts:660-668`, `:883-888`).

### The existing proofs

- `packages/plugin-issue-gate` is the w7 proof: a bundled plugin with `capabilities: [PluginCapability.HooksGate]` and one `registerHook` call (`packages/plugin-issue-gate/src/IssueGate.ts:51-67`). A pure function holds the decision, so a table test can import it (`IssueGate.ts:20-49`).
- The host registers a bundled plugin in two places: `BUNDLED_MODULES` (`apps/agent-harness-api/src/Modules.ts:52-54`, `:123-125`) and `config/plugins.desktop.yaml` (`config/plugins.desktop.yaml:21-22`, `:79-80`).
- The opt-in live proof pattern is `scripts/PluginDataLive.ts` (703 lines) with `runFake()` run by `tests/e2e/PluginDataLive.test.ts:1-21`. It prints `START` and `END` lines with seconds, prints `STALE: <step>` over a limit, and stops what it started by pid (`scripts/PluginDataLive.ts:1-45`). The WebView2 spec pattern is `tests/e2e/PluginData.webview2.ts:1-40`.
- The checklist shape of a plugin skill is `.claude/skills/agha-add-plugin-data/SKILL.md` (12 numbered rules).

### Gaps found while reading (they shape the design)

1. **No app surface for the audit.** `plugin.audit` is excluded from app invalidation: "the plugin audit trail has no app surface yet: it is read on demand" (`apps/agent-harness-app/src/features/events/invalidation/index.ts:48-49`). `plugins.list` shows grant states, not audit facts. So "an audit entry in plugins.list" is not possible today.
2. **The audit event has no scope row.** `EVENT_TYPE_SCOPES` has no pattern for `plugin.*`, so `eventTypeScope("plugin.audit")` falls to `events:read` (`packages/protocol/src/Scopes.ts:117-148`). The audit says it is "never public metadata" (`packages/event-bus/src/Types.ts:64`). A guard or a scope row is missing.
3. **A stale doc line.** `docs/PLUGIN_CAPABILITIES.md:90` says the host keeps the last 100 denials as `PluginGrants.denials()`. The method is not in `packages/host/src/PluginGrants.ts`, and no code reads it. The only trail of a denial is the audit event.
4. **Second scrubber sees scrubbed text.** The built-ins run before a plugin hook (`docs/HOOKS.md:138`). A plugin scrubber sees the output after `builtin:secret_scrub` ran once. It only has work when its pattern is one core does not know. The sample must use such a pattern.

## Design

### Package

`packages/plugin-capability-sample`, npm name `@agent-harness/plugin-capability-sample`. It copies the layout of `packages/plugin-issue-gate` (`package.json` exports `./Sample` and `./Probe`, `src/`, `tsconfig.json`).

Two plugin modules in one package:

| Module | Plugin name and row id | Purpose |
|---|---|---|
| `src/Sample.ts` | `capability-sample` | Uses the four seams with its grants. |
| `src/Probe.ts` | `capability-sample-probe` | Declares only `hooks_observe`. Tries the other seams and proves the denial. |

Pure files, importable by tests and by the live script (as `Manifest.ts` is for notes):

| File | Holds |
|---|---|
| `src/Names.ts` | The plugin ids, the hook id, the tool name, the event type, the collection name, the secret shape and its replacement text. One home for each string. |
| `src/Scrub.ts` | `sampleScrub(text): { text, hits } | null`. A pure function. |
| `src/Manifest.ts` | `sampleNotesManifest()`: the collection manifest as plain data. |
| `src/Tool.ts` | The tool spec and the pure `runSampleTool(input, store)`. |

The sample is not a feature. Its text (the tool description) is guarded by the evidence gate only if it ships in the default config (see Risks 3).

### Capabilities declared

`Sample.ts` declares, explicitly (not by the bundled default):

```
capabilities: ["hooks_gate", "turn_tools", "events_publish"]
data: { collections: ["sample-notes"] }
```

The `data` field adds `data:sample-notes` (`packages/kernel/src/CapabilityCtx.ts:73-77`). A scrubber that only rewrites output needs `hooks_gate` because `post_tool_use` is a `gate_modify` event and only a gate may modify (`docs/HOOKS.md:13`, `:74`). `hooks_observe` would not be enough.

No `contribute_tools`: the tool is offered by the turn, not registered in the static `tools` registry. The test must prove that `contribute_tools` alone is not enough (`docs/PLUGIN_CAPABILITIES.md:123`).

`Probe.ts` declares `capabilities: ["hooks_observe"]` and nothing else. Because it sets the field, the implicit `contribute_*` default does not apply (`CapabilityCtx.ts:119-127`). It has no `data` field.

All of this is bundled, so the host grants it at once with `granted_by = bundled` (`docs/PLUGIN_CAPABILITIES.md:96`). The proof therefore runs without a person approving. The approval path (`plugins.grants.approve`) is already proven by `tests/host/PluginGrants.test.ts`. The sample adds a user-tier case in the fake test only (see Tests).

### Seam 1: the second scrubber (`post_tool_use`)

Registration, in `Sample.ts` `apply`:

```ts
registerHook(ctx, { id: "acme_scrub", event: "post_tool_use", kind: "gate", handler })
```

No `matcher`: it covers every tool, like the core hook. The handler calls `sampleScrub(payload.tool_response)`. It returns `undefined` when nothing matched. It returns `{ decision: "allow", reason, modified_output }` on a hit, as the core hook does (`BuiltinHooks.ts:307-310`).

The secret shape is a made-up internal token, `acme_tok_` followed by 16 or more letters and digits. Core does not know it (`scrubPatterns` has known vendor formats and name-based rules: `docs/SECRETS.md:83`). The replacement is `[secret:plugin:capability-sample]`.

Exact behaviour asserted:

| # | Case | Expected |
|---|---|---|
| S1 | A tool result holds `acme_tok_AAAAAAAAAAAAAAAA` | The text the model reads has `[secret:plugin:capability-sample]`. The token is gone. |
| S2 | A result holds both an `acme_tok_` token and an AWS access key id | Both are gone. The key id shows `[secret:detected:aws_access_key_id]` (core). The token shows the plugin text. Core hit first, plugin second. |
| S3 | A result holds neither | The result is unchanged. The plugin returns nothing. |
| S4 | The plugin hook is gone (unmount) and the result holds an `acme_tok_` token | The token passes (core does not know it). This proves the second scrubber was the only guard for that shape. |
| S5 | The plugin returns a `modified_output` that re-inserts a core-detectable secret (a hostile variant in a test fixture) | `builtin:secret_scrub` runs again on the changed payload and removes it. The final output has no secret. This proves "a plugin may add a scrubber and never replace the core one". |
| S6 | A plugin hook that throws | The gate fails closed: the call is blocked and the reason names the plugin (`docs/HOOKS.md:141`). |
| S7 | A try to register `builtin:secret_scrub` from the plugin | The id becomes `plugin:capability-sample:secret_scrub`. The core hook is unchanged and still first (`docs/HOOKS.md:137`). |
| S8 | The dispatcher lists the hooks of `post_tool_use` | `builtin:secret_scrub` comes before `plugin:capability-sample:acme_scrub`. |

The record of the hook is `hook.completed` in the turn. It says how many hits and which kind (a number and a name, never the value). The plugin must not put the token in `reason`.

### Seam 2: the per-turn tool (`turnTools`)

Registration:

```ts
registerTurnTools(ctx, { id: "notes", factory })
```

The factory returns a runtime with one tool, `sample_note`. The tool takes `{ text: string }`. It stores one record in `sample-notes`, publishes one event (seam 3) and answers with the record id. Its `access` is `write`.

Why a per-turn tool and not a static one: the factory can read the session id and put it into the record scope. The sample shows that the factory gets `session.id` and `TurnServices` only.

Scope of the record: `session` scope with the session id from `services.sessionId`. `sample-notes` lists scopes `["session", "user"]`.

Exact behaviour asserted:

| # | Case | Expected |
|---|---|---|
| T1 | A turn starts, the plugin holds `turn_tools` | `sample_note` is in the tool union of the turn. `host.toolOwner(sessionId, "sample_note")` is `capability-sample` (`docs/PLUGIN_CAPABILITIES.md:131`). |
| T2 | The model calls `sample_note` with a text | One record exists in `sample-notes` with the session scope. The call result holds the record id. |
| T3 | A tool result holds an `acme_tok_` token (the model asked to store a note that contains one) | The model reads the scrubbed text (seam 1 applies to plugin tools too: `post_tool_use` matches every tool). The stored record is what the tool stored. See Open question 2. |
| T4 | A second plugin offers a tool with the name `sample_note` | It is dropped and logged as `plugin:<id>`. The first keeps the name (`PluginTurnTools.ts:78-81`). |
| T5 | The factory throws or takes over 2 s (fixture variant) | No tool for that turn. The turn does not fail (`docs/PLUGIN_CAPABILITIES.md:129`). |
| T6 | The grant is revoked (`plugins.grants.revoke`) | The plugin is remounted. The next turn does not offer `sample_note` (`docs/PLUGIN_CAPABILITIES.md:127`). |
| T7 | The turn ends, is cancelled or fails | The cleanup of the factory ran once (`PluginTurnTools.ts:105-120`). The sample's cleanup writes a `log` line only. |
| T8 | The plugin declares `contribute_tools` but not `turn_tools` (a fixture variant) | `registerTurnTools` throws `capability_denied`. Nothing is offered. |

### Seam 3: the plugin event

The tool (seam 2) calls `ctx.pluginEvents.publish("plugin.capability-sample.note_added", { note_id, session_id })`. The data holds ids and small state, never the note text (the audit rule and the secrets rule: `docs/PLUGIN_CAPABILITIES.md:193`; `docs/SECRETS.md:85`).

Type shape check: three segments, so `rest.length` is 1 and the wake rule does not apply (`packages/kernel/src/PluginEvents.ts:42-44`). The type does not end with a wake op.

The plugin also subscribes, to prove the read path. `Probe.ts` is not used for this. `Sample.ts` declares `events_subscribe:plugin.capability-sample.*` (its own topic) and logs the count. This keeps the sample from reading core topics. See Open question 3 for core topics.

Exact behaviour asserted:

| # | Case | Expected |
|---|---|---|
| E1 | The tool runs | One event of type `plugin.capability-sample.note_added` is on the bus, source `plugin:capability-sample`, tenant stamped by the host. |
| E2 | The event is read through `events.read` | The data has `note_id` and `session_id` and no note text. |
| E3 | The plugin publishes `plugin.other.x` | The call throws (the type must start with `plugin.capability-sample.`). Test-only variant. |
| E4 | The plugin publishes a type with a wildcard, or `plugin.capability-sample.notes.create` | Refused (wildcard; data wake shape: `PluginEvents.ts:34-44`). |
| E5 | The plugin has no `events_publish` grant (the probe variant) | `publish` throws `capability_denied` (`PluginEvents.ts:80-82`). |
| E6 | The write rolls back (a quota error on the record) | The tool publishes no event. The event goes after the commit, on the transactional path. See the ordering rule below. |
| E7 | The subscriber gets the event | It gets a frozen copy (`docs/PLUGIN_CAPABILITIES.md:153`). A mutation attempt does not change the bus copy. |
| E8 | A subscribe to `external.*` or `notification.*` without a matching grant, or with one | No event arrives. The deny list wins over the grant (`docs/PLUGIN_CAPABILITIES.md:152`). |

Ordering rule for E6: the tool writes the record first, then publishes. Publishing is through `ctx.pluginEvents`, which sits on the transactional bus path (`docs/PLUGIN_CAPABILITIES.md:220`). The sample must not publish before its write has committed. If the write throws, the tool returns a failed outcome and publishes nothing.

### Seam 4: `ctx.data`

`apply` declares the collection once:

```ts
const notes = await dataOf(ctx as Context).collection("capability-sample", sampleNotesManifest())
```

(as `packages/plugin-notes-data/src/Notes.ts:13`). The plugin injects `["hooks", "turnTools", "data", "events"]`. The service key for events is the one the kernel provides for `ctx.pluginEvents`; the build step must confirm its name (see Open question 5).

Manifest: tier `document`, scopes `["session", "user"]`, `schema_version: 1`, a small JSON schema `{ text: string, scrubbed: boolean }`, `api: "none"` (closed by default: `.claude/skills/agha-add-plugin-data/SKILL.md` rule 7). The `limits` are `max_rows: 100` so the proof cannot fill the disk.

State kept: one counter record `scrub-stats` in scope `user` that the hook increments (`hits` count, a number only). This shows `ctx.data` used from a hook, not only from a tool.

Exact behaviour asserted:

| # | Case | Expected |
|---|---|---|
| D1 | The plugin mounts | The collection `capability-sample/sample-notes` is `active` in the ledger. |
| D2 | The tool stores a note | The record has the session scope and the text. A change event `plugin.capability-sample.sample-notes.create` is written in the same transaction (`docs/PLUGIN_DATA.md:100`). |
| D3 | The hook scrubs a result | The counter record `scrub-stats` goes up by the number of hits. The value of the token is in no record. |
| D4 | The plugin has no `data:sample-notes` grant (probe variant) | `dataOf(ctx).collection(...)` throws `capability_denied`. |
| D5 | The host restarts | The records and the counter are still there. |
| D6 | The plugin unmounts | The data stays (`disabled`, `docs/PLUGIN_DATA.md:95`). Hooks, tool and subscription are gone. |

A hook handler that writes data counts against the hook timeout (2 s). The write is one small upsert. If it is late, the gate fails closed. See Risks 2.

### The denial path (`Probe.ts`)

`capability-sample-probe` is bundled and declares `capabilities: ["hooks_observe"]`. Its `apply`:

1. Registers an observer hook on `post_tool_use` (allowed).
2. Calls `registerTurnTools` inside a `try`. Expects `capability_denied`.
3. Calls `ctx.pluginEvents.publish("plugin.capability-sample-probe.ping", {})` inside a `try`. Expects `capability_denied`.
4. Calls `dataOf(ctx).collection(...)`. Expects `capability_denied`.
5. Registers a gate hook (needs `hooks_gate`). Expects `capability_denied`.
6. Stores the list of error codes in a plain `probe.result` the test and the demo can read. The code is `AiErrorCode.CapabilityDenied`, never the literal (`AGENTS.md`, "Shared constants and ratchet guards").

Each refused call is one `plugin.audit` fact with kind `capability_denied`, `plugin` `capability-sample-probe` and the capability wire string (`packages/host/src/PluginAudit.ts:71-73`; `docs/PLUGIN_CAPABILITIES.md:184`).

Why the probe is bundled and not a path row: a bundled plugin mounts in the packaged app through `BUNDLED_MODULES`. A path row would use the loader path, which differs in a bundle (`2026-12-17-plugin-capabilities-plan.md:183`). The default-closed rule for a non-bundled plugin with no grant is proven in the fake test with a path fixture (see Tests, case G1).

| # | Case | Expected |
|---|---|---|
| X1 | The probe mounts | Status `active`. The four refused calls each threw an error whose code is `capability_denied`. |
| X2 | `plugins.list` | The row of the probe shows trust `bundled` and one capability entry: `hooks_observe`, state `granted`, enforced true. It shows no `turn_tools` entry, because it did not declare it. |
| X3 | The audit | Four `capability_denied` facts for the probe (turn tools, events, data, gate). Each has `tier: "bundled"`, a non-empty `code_hash`, `actor: "capability-sample-probe"`. No fact holds a note, a token or an argument. |
| X4 | The probe, with `contribute_tools` declared but not `turn_tools` | Still `capability_denied` for `registerTurnTools` (T8). |

Not covered here: a person approving or denying a request. That is `tests/host/PluginGrants.test.ts` and the ask UI (w2 of the plan, not built: `docs/PLUGIN_CAPABILITIES.md:105`).

### Safe mode and kill

| # | Case | Expected |
|---|---|---|
| K1 | Safe mode on (`AGENT_HARNESS_SAFE_MODE=1`) | Both sample plugins are bundled, so both mount. A path-row copy of the sample (fixture, user tier) fails at start with `safe mode: only bundled plugins mount` (`Boot.ts:889-892`). |
| K2 | `plugins.safe_mode.set { enabled: true }` | One `safe_mode` audit fact, actor the caller. It takes effect at the next host start (`docs/PLUGIN_CAPABILITIES.md:197`). |
| K3 | `plugins.kill { id: "capability-sample" }` | In order: the hooks leave the dispatcher (the second scrubber stops), the turn tools leave the registry (the next turn has no `sample_note`), then the plugin unmounts. One `kill` audit fact. The row is off at the next boot (`docs/PLUGIN_CAPABILITIES.md:201-207`). |
| K4 | After K3, a result holds an `acme_tok_` token | The token passes (same as S4). Core is the only scrubber. |
| K5 | After K3, a result holds an AWS key id | Still scrubbed by core. The core scrubber is not affected by a kill. |
| K6 | `plugins.kill_all.set { enabled: true }` | The bundled sample keeps running (`docs/PLUGIN_CAPABILITIES.md:209`). The path-row copy is refused with `capability_denied` and one audit fact. |
| K7 | A kill stage throws (a fixture) | The next stage still runs (`docs/PLUGIN_CAPABILITIES.md:201`). |
| K8 | Safe mode, and a hook of the sample is in flight when the host stops | No verdict leaks. A late answer from an unmounted plugin is dropped (`docs/HOOKS.md:146`). |

K6 shows the honest limit: the global kill does not touch a bundled plugin. The kill that stops a bundled plugin is `plugins.kill { id }` (K3).

### Audit events (full list the proof expects)

| Fact | When | Kind |
|---|---|---|
| Grant of each declared capability of `capability-sample` | First mount | `grant_transition`, actor `bundled` |
| Grant of `hooks_observe` of the probe | First mount | `grant_transition` |
| Four refusals of the probe | First mount | `capability_denied` |
| `plugins.kill` of the sample | K3 | `kill` |
| `plugins.safe_mode.set` | K2 | `safe_mode` |

The test reads them from the bus (`PluginAudit` `publish` dependency, as `tests/host/PluginAudit.test.ts:19` does) and from `events.read` in the live run. The test asserts that the payload keys are exactly the documented ones (`docs/PLUGIN_CAPABILITIES.md:182-191`) and that no value of a note or token is in any payload.

### What the demo shows (the owner can SEE it)

Where the app shows each seam today:

| Seam | What the owner sees | Where |
|---|---|---|
| Tool | The model calls `sample_note`. The tool call and its result show in the chat feed like any other tool. | Chat |
| Scrubbed output | The tool result shows `[secret:plugin:capability-sample]` where the token was. | Chat, tool result |
| Hook record | `hook.started` and `hook.completed` lines for `plugin:capability-sample:acme_scrub` in the trace. | Trace view |
| Grants and denial | The Plugins tab row of `capability-sample` shows `granted` for each capability. The probe row shows only `hooks_observe`. | Settings, Plugins (`apps/agent-harness-app/src/features/settings/PluginsTab.tsx`) |
| Event | Read through `events.read`: type `plugin.capability-sample.note_added`. | Script output |
| Data | The record of the note, read with the SDK or the database (read only). | Script output |
| Audit | The `plugin.audit` facts, read through `events.read`. | Script output |
| Kill | After `plugins.kill`, the Plugins tab row is off, and the next turn has no `sample_note`. | Plugins tab, chat |

The audit has no app surface (Gap 1). So the owner sees the audit in the script output and in the WebView2 report, not in `plugins.list`. The proof does not add a screen for it. Open question 1 asks whether to add a small read-only list to the Plugins tab. The recommended default is no: that is a separate slice.

The sample must make the demo easy to read. A Plugins-tab description string (the `description` field of the row, plain text) says: "Capability sample: scrubs acme_tok_ tokens, offers sample_note, publishes plugin.capability-sample.note_added."

## Steps

Prefix `s` (sample). Each step is one observable behaviour with tests and docs, and each one leaves `bun run test:guards` green.

| Step | Behaviour | Packages | Tests | Size | Depends on |
|---|---|---|---|---|---|
| s0 | Pure core: `Names.ts`, `Scrub.ts`, `Manifest.ts`, `Tool.ts` and the package skeleton (no plugin mounts yet). `sampleScrub` strips `acme_tok_` tokens and nothing else. | `plugin-capability-sample` | Table test of `sampleScrub` (S1, S3 text cases), manifest parses with `parsePluginCollection` | S | none |
| s1 | The second scrubber: `Sample.ts` registers `acme_scrub` with `hooks_gate`. S1 to S8 hold on the real dispatcher. | `plugin-capability-sample`, test only in `tests/host` | `tests/host/CapabilitySampleHook.test.ts`: table S1 to S8 (core first, plugin second, core again after a plugin change, fail closed, unmount, `builtin:` id rewrite) | M | s0 |
| s2 | State: the collection `sample-notes` and the counter record. D1, D3, D5, D6. | `plugin-capability-sample` | Extends the same test file with D1, D3, D5, D6 on a temp libSQL file, as `tests/plugin-data/NotesExample.test.ts` does | S | s1 |
| s3 | The per-turn tool `sample_note`. T1 to T8 and D2. | `plugin-capability-sample` | `tests/host/CapabilitySampleTool.test.ts` with `pluginTurnTools` as `tests/host/PluginTurnTools.test.ts:1-60` does (table T1 to T8) | M | s2 |
| s4 | The plugin event `note_added`. E1 to E8. | `plugin-capability-sample` | `tests/host/CapabilitySampleEvents.test.ts` (publish rules table, rollback leaves no event, frozen copy) | M | s3 |
| s5 | The probe and the denial path. X1 to X4, D4, E5, T8, and the four audit facts. | `plugin-capability-sample` | `tests/host/CapabilitySampleProbe.test.ts` | S | s1 |
| s6 | Kill and safe mode on the sample. K1 to K8. | `plugin-capability-sample` (fixtures) | `tests/host/CapabilitySampleKill.test.ts` with a path-row fixture for the user-tier cases | M | s3, s5 |
| s7 | Register in the packaged config: `BUNDLED_MODULES` rows for `./Sample` and `./Probe`, two rows in `config/plugins.desktop.yaml`, a guard that every shipped plugin is in `BUNDLED_MODULES` stays green. Decide the default (Open question 4). | `apps/agent-harness-api`, `config` | `tests/guards` (bundle guard) and a mount check in the fake e2e | S | s6 |
| s8 | The fake e2e and the golden step (see Tests and guards). | `scripts`, `tests/e2e`, `tests/golden` | `tests/e2e/CapabilitySampleLive.test.ts` (fake), golden `G65` (name to be confirmed) | M | s7 |
| s9 | The live opt-in script `scripts/CapabilitySampleLive.ts` and the WebView2 spec `tests/e2e/CapabilitySample.webview2.ts`, written and not run if the CDP route is still blocked. | `scripts`, `tests/e2e` | Run by the owner | M | s8 |
| s10 | The skill `agha-add-plugin-hook`, the docs (see Docs to update) and the evidence rows if needed. | `.claude/skills`, `docs` | `bun run docs:check` | S | s8 |

Recommended order: s0, s1, s2, s3, s4, s5, s6, s7, s8, s9, s10. s4 and s5 can run in parallel after s3 and s1. s1 is the first step with a user-visible result (a scrubbed output). Nothing in s0 to s6 touches core.

Core touches (all optional, none in the main path): the stale line in `docs/PLUGIN_CAPABILITIES.md:90` (Gap 3) and the scope row for `plugin.audit` (Gap 2). Each is its own small step if the owner agrees (Open question 1).

## Tests and guards

### Fast tier (tables)

The tests in s1 to s6 are table-driven, one behaviour per row, and reuse the existing worlds: `bootHarness` with a `baseUrl` and `reload.cacheDir` (`tests/host/PluginTurnTools.test.ts:18-33`), the audit world of `tests/host/PluginAudit.test.ts:19-35`, and the hook world of `tests/host/PluginHooks.test.ts`. They use no new step text. They do not repeat an assertion of `PluginHooks.test.ts` or `PluginGrants.test.ts`: those prove the seam; these prove the sample uses it.

Not repeated here (already proven): the dispatcher order, the budget, the breaker, the grant reducer, the `mayPluginReceive` table.

### Guards

| Guard | What it keeps true |
|---|---|
| `BuiltinMint.test.ts` | The sample contains no `builtin:` id and no `builtin: true`. S7 proves the runtime side. |
| The bundled-modules guard (`tests/guards/BundleGuards.test.ts`) | Both modules are in `BUNDLED_MODULES`. |
| `PluginAuditWritePath.test.ts` | The sample never writes the audit. The sample imports no audit module. |
| `PluginEventsOnlyService.test.ts` | The sample reaches the bus only through `ctx.pluginEvents`. |
| `PluginWritePath.test.ts` | The sample writes data only through the collection handle. |
| Ratchet guard (`bun run test:guards`) | The sample uses `AiErrorCode.CapabilityDenied`, `PluginCapability.*`, `PluginAuditKind.*` and the event type constants. It writes no literal wire string outside `Names.ts`. |

A new guard is not needed. A new source test is: "a plugin package may not import the never-list modules" is planned in the capabilities plan (`2026-12-17-plugin-capabilities-plan.md:176`). If it exists at build time, the sample runs under it. If it does not, the sample adds no row for it.

### Fake mode in `tests/e2e`

`tests/e2e/CapabilitySampleLive.test.ts` runs `runFake()` of `scripts/CapabilitySampleLive.ts`, as `tests/e2e/PluginDataLive.test.ts:1-21` does for plugin data.

`runFake()` starts a real server on a free port with the scripted fake provider and a temp libSQL file. The fake provider script:

1. Turn 1: calls `sample_note` with a text that holds a made-up `acme_tok_` token and an AWS access key id (both fake, never real).
2. The model's next step reads the result. The test reads the stored turn context (not the model's words).

Facts read from the wire and the database, never from the model:

| Step | Fact |
|---|---|
| 1 | `plugins.list` shows both plugins `active`, trust `bundled`, and the expected capability entries (X2). |
| 2 | The tool call result in the turn context has `[secret:plugin:capability-sample]` and `[secret:detected:aws_access_key_id]` and neither raw value (S1, S2). |
| 3 | `sample-notes` has one record in the session scope. The counter record shows the hit count (D2, D3). |
| 4 | `events.read` has one `plugin.capability-sample.note_added` event, source `plugin:capability-sample` (E1, E2). |
| 5 | `events.read` has the four `capability_denied` facts of the probe and the grant facts (X3). |
| 6 | `plugins.kill { id }`, then a second turn: no `sample_note`, and a token passes while the AWS key id is still scrubbed (K3 to K5). One `kill` fact. |
| 7 | A restart with `AGENT_HARNESS_SAFE_MODE=1`: both sample plugins still `active` (K1). |

Each step prints `START` and `END` with seconds and a limit that prints `STALE: <step>`. It uses a minimal environment, stops by pid, and removes the temp folder (`AGENTS.md`, "Running commands").

### Golden step

One new golden step in the fast tier, for example `G65` "Plugin capability sample" (title and description go in `tests/golden/support/Titles.ts` next to G62, `Titles.ts:52`, and in the table of `docs/GOLDEN.md:144-150`). Run only with `bun run golden --only=G65`.

It runs the fake path above through the real host with the shipped plugins file. It has no cost and needs no AWS. The app tier already starts the sidecar with `config/plugins.desktop.yaml` (G50, G51: `docs/GOLDEN.md:15`), so s7 puts the sample under that check too: a sample plugin that fails to mount in the compiled sidecar makes G50 or G51 fail.

The golden manifest is a protected path (`docs/HOOKS.md:128`). The owner or a person edits it. An agent edit asks.

### Live opt-in script

`scripts/CapabilitySampleLive.ts`, in the style of `scripts/PluginDataLive.ts`:

- Header comment with usage, as `PluginDataLive.ts:1-30` does: `bun scripts/CapabilitySampleLive.ts [--fake] [--shots <dir>] [--model <provider:offering>]`.
- Live (default): `aws sts get-caller-identity --profile root-dev` first. It stops with exit 2 when the login is not valid. It never runs `aws sso login` (`PluginDataLive.ts:3-6`).
- It builds the standalone host (`scripts/BuildSidecar.ts`), starts it on a temp data folder, a free port and a launch token, with the plugins file `config/plugins.desktop.yaml` and the sample active. At most about 4 agent turns (one tool call turn, one after the kill).
- It stops only what it started, by pid, and removes the temp folder in every case.
- Every fact is read from the REST, SSE or WebSocket wire or from the database opened read only (`bun:sqlite`), never from the agent's words.
- It prints `SKIP` with the reason for a fact the tree cannot serve, and `STALE: <step>` over a limit (`PluginDataLive.ts:21-23`).
- Opt-in: no golden tier and no default gate. Only `--fake` has a test.
- The model call uses the Haiku profile the other live scripts use (`PluginDataLive.ts:4-5`). The prompt asks the model to call `sample_note` with a fixed text. The facts do not depend on the reply.
- Add `bun run test:capability-sample-live` to `package.json` scripts, next to `test:plugin-data-live`.

### WebView2 check

`tests/e2e/CapabilitySample.webview2.ts`, in the style of `tests/e2e/PluginData.webview2.ts:1-40`. Status of the route: the CDP attach is refused in every normal build, and the managed app keeps its engine address and token private (`PluginData.webview2.ts:2-6`; the last commits on `dev` say the same for the harness pages). So the spec is written, and it may not run. It prints `PENDING` (exit 0) off Windows, without the managed build or without a valid AWS login (`PluginData.webview2.ts:29-31`).

What the check does in the real app, through Windows UI Automation:

1. Start the managed app (`startManaged`) and open Settings, Plugins.
2. Assert that the rows `capability-sample` and `capability-sample-probe` exist and are active, and that the sample row shows its capabilities as granted.
3. Open a chat, choose the Haiku model, and send: "Call sample_note with the text `hello acme_tok_AAAAAAAAAAAAAAAA`."
4. Assert that the chat shows a `sample_note` tool call and that its result text has `[secret:plugin:capability-sample]` and not the token. Take a screenshot of the tool result.
5. Open the trace and assert a `hook.completed` line for `plugin:capability-sample:acme_scrub`.
6. Read the app database, opened read only: one `sample-notes` record, one `plugin_events` row for the data write.
7. In Settings, Plugins, turn the sample row off (or use the kill if the tab offers it). Send the same prompt. Assert that no `sample_note` tool call is possible and the token is not scrubbed by the plugin.
8. Print `SKIP` for the checks that need the private route (`events.read` of the audit facts), with the reason, as `PluginData.webview2.ts:37-38` does. The audit facts are proven by the fake and live scripts.

A step over 10 minutes prints `STALE`. The app is stopped by pid at the end in every case. The row for this spec goes into `WEBVIEW2_TESTS.md` (the table the last commit edited). The agent does not run the spec.

## The skill: `agha-add-plugin-hook`

Folder `.claude/skills/agha-add-plugin-hook/SKILL.md`. Front matter, in the style of `agha-add-plugin-data`: a `name` and a `description` that says when to use it ("Checklist for adding a hook, a per-turn tool or a plugin event to a plugin through the capability seams. Use when a plugin calls `registerHook` or `registerTurnTools`, declares `hooks_gate`, `hooks_observe`, `turn_tools` or `events_*`, or adds a second scrubber.").

Body outline (content to write in step s10; it says "Read `docs/PLUGIN_CAPABILITIES.md` and `docs/HOOKS.md` first. The model to copy is `packages/plugin-capability-sample` (hook, tool, event, data) and `packages/plugin-issue-gate` (a gate with lookups)."):

1. Declare: set `capabilities` explicitly. A bundled plugin without the field gets only `contribute_*` by default, which includes `turn_tools` (`CapabilityCtx.ts:119-127`). Never rely on that.
2. Pick the hook kind: observe (`hooks_observe`) cannot change anything. A gate (`hooks_gate`) may block, ask or modify. A `post_tool_use` change needs `hooks_gate`.
3. A hook is a pure function plus a thin `registerHook` call. Put the decision in a pure exported function so a table test can import it.
4. Rules of a plugin hook: the id is `plugin:<row>:<id>`; never write `builtin:` or `builtin: true`; allow is defer; a gate fails closed; 2 s default, 5 s maximum; 50 calls per turn; a breaker at 5 failures. A scrubber only adds: `builtin:secret_scrub` stays in core and runs last. Use a pattern core does not know.
5. A hook must not put a secret, a prompt or an argument in `reason` or in any record. Put counts and kinds only.
6. Lookups: `call.lookups` is read only and needs the hook capability. No write.
7. Turn tools: `registerTurnTools` needs `turn_tools` (`contribute_tools` does not suffice). The factory gets `TurnServices` only. Fail fast: a slow factory offers nothing. A tool name that core or another plugin has is dropped. Put cleanup in `cleanup`, once.
8. Tool text: a tool description is model-facing. If it ships by default, check the evidence gate (`AGENTS.md`, "Evidence gate").
9. Events: `events_publish` publishes `plugin.<own id>.**` only. No wildcard, no wake shape (a four-segment type ending `create`, `update` or `delete`). Data is ids and small state. Publish after the write commits. `events_subscribe:<topic>` is one grant per topic and never widens. `external.*` and per-person types are never delivered.
10. Data: follow `agha-add-plugin-data`. Name the collection in `data.collections`. Write through the collection handle only.
11. Constants: use `PluginCapability`, `AiErrorCode.CapabilityDenied`, `PluginAuditKind`, `EventType`. Never write the wire string.
12. Never-list: do not reach the hook dispatcher, the approval answer, the permission core, the trust, grant and audit stores, or the supervisor (`docs/PLUGIN_CAPABILITIES.md:156-168`).
13. Register: `BUNDLED_MODULES`, a row in `config/plugins.desktop.yaml`, and load `bundle-safety` (plain data options, `{ source: () => value }` for an instance).
14. Tests: one table per rule, in `tests/host`. Prove the denial: the same call without the grant throws `capability_denied`. Prove unmount, revoke and kill remove the hook and the tool.
15. Docs and checks: `docs/HOOKS.md`, `docs/PLUGIN_CAPABILITIES.md`, `CHANGELOG.md`; run `bun run golden --tier=fast`, `bun run test:guards` and `bun run docs:check`.

The skill file is not edited here. It is written in s10. The `.claude/skills` folder is not a protected path in `PROTECTED_PATHS` (`docs/HOOKS.md:128`), but the owner should confirm (Open question 6).

## Packaged-app risks

Read `docs/BUNDLE_CONTRACT.md` and the `bundle-safety` skill first.

1. **Two `BUNDLED_MODULES` rows.** `@agent-harness/plugin-capability-sample/Sample` and `/Probe` need a row each in `apps/agent-harness-api/src/Modules.ts` (the import list at lines 52-54 and the map at lines 123-125) and in `config/plugins.desktop.yaml`. A missing row means the plugin "is not mounted" in the app and the proof passes in sources only.
2. **Package `exports`.** The `package.json` needs `./Sample` and `./Probe` entries, like `packages/plugin-issue-gate/package.json` (`./IssueGate`). The row module string must match.
3. **Options are plain data.** The sample takes no option that is an instance. If a test needs one, pass `{ source: () => value }`.
4. **Keep `@agent-harness/*` external.** The sample imports `@agent-harness/kernel`, `@agent-harness/plugin-data` and `@agent-harness/core` by package name so there is one class identity for `registerHook` and the errors (`docs/PLUGINS.md:9-10`, `:135`).
5. **No `import.meta.dir` or `__dirname`.** The sample reads no file at run time.
6. **No child process, no worker.** The sample needs no `WORKERS` row and no `windowsHide`.
7. **The collection and libSQL.** The app uses libSQL only (`docs/PLUGIN_DATA.md:96`). The fake test runs on libSQL too.
8. **Prove it in a bundle.** G50 and G51 start the compiled sidecar with the shipped plugins file. s7 adds the sample to that file, so they cover the mount. For the hook and the tool in the bundle, the live script builds the standalone host as `BundledGrepProof.ts` does and runs a turn through it (`bun scripts/BundledGrepProof.ts --kind compiled --work <new folder>` is the model).
9. **Default in the shipped config.** If the sample is on by default, a user sees a tool `sample_note` and a scrubber of a made-up token in every chat. See Open question 4.

## Docs to update

| Page | Change |
|---|---|
| `docs/PLUGIN_CAPABILITIES.md` | New section "Proof: the capability sample (w10)" after "Proof: issue-gate (w7)" (`:211-213`), with the same facts as Design. Fix the status block (`:3`, `:215-223`): w10 built. Fix `:90` (Gap 3): the denial trail is the audit event, `PluginGrants.denials()` does not exist. |
| `docs/HOOKS.md` | In "Plugin hooks" (`:133-151`), add a line: the second scrubber is `plugin:capability-sample:acme_scrub` and `builtin:secret_scrub` still runs first and last. Fix the stale sentence "Not built: turn tools for plugins" (`:151`): turn tools are built (w4). |
| `docs/PLUGINS.md` | A short "Example plugins" line that names `plugin-capability-sample` next to `plugin-notes-data` (`docs/PLUGINS.md:43`). |
| `docs/PLUGIN_DATA.md` | One line in "Example: notes-data" that a second example, `capability-sample`, keeps session-scope records and a counter. |
| `docs/SECRETS.md` | At the `builtin:secret_scrub` row (`:80`), say a plugin may add a scrubber that runs after it and cannot remove it. |
| `docs/EVENT_BUS.md` | In "Plugin events service", name the sample event as an example. |
| `docs/GOLDEN.md` and `tests/golden/support/Titles.ts` | The new golden row. |
| `docs/specs/2026-12-17-plugin-capabilities-plan.md` | Status line: w10 built, with what was built. |
| `docs/specs/2026-12-18-plugin-sample-proof-plan.md` (this file) | Status moves to "Built" and the how-it-works text moves into `docs/PLUGIN_CAPABILITIES.md` (`AGENTS.md`, "Docs and specs"). |
| `WEBVIEW2_TESTS.md` | A row for the new spec. |
| `CHANGELOG.md` | One entry. |
| `docs/README.md` and `docs/specs/README.md` | The owner adds the index rows (not part of this task). |

Run `bun run docs:check` after the doc changes.

## Risks

1. **The sample is shipped code.** A bundled plugin that scrubs a made-up token and offers a tool is noise in the product. Mitigation: Open question 4 (default off in the desktop file, on in the test and live configs).
2. **A hook that writes data can time out.** The counter write is inside a gate with a 2 s limit that fails closed (`docs/HOOKS.md:141`). A slow database would block tool results. Mitigation: the counter write is best effort after the scrub decision and is not awaited by the verdict, or the sample keeps the count in memory and writes it at turn end. The build step chooses and tests it (a slow-store case in s2).
3. **Tool text and the evidence gate.** The tool description is guarded text (`AGENTS.md`, "Evidence gate"). The rule names core files, the system prompt, agent files and tool descriptions such as `bashDescription`. A bundled plugin's text gets a row keyed `<plugin>/<id>` with a report (`2026-12-17-plugin-capabilities-plan.md:116`). If the tool ships by default, the build needs a report in `docs/specs/reports/` and a row in `tests/guards/evidence-gate.json`. If it ships off, the description is plain demo text and the owner decides whether a row is needed (Open question 4).
4. **The scrubber could weaken core.** It cannot: a plugin id is prefixed, the built-ins run again after a plugin change, and `builtin:secret_scrub` is last (S5, S7, S8). The risk is a wrong test, not a wrong design. S5 must use a real core-detectable secret so it fails if the order is wrong.
5. **Secrets in the sample.** Test tokens must be fake and obviously fake, and must not look like a real vendor key a secret scanner would flag in the repository. Use `acme_tok_` plus a fixed string, and build an AWS-shaped id at run time in the test, never as a literal in a committed file.
6. **A grant is a control, not a sandbox.** The sample is in-process, so it can still do anything the process can. The docs must say so (`2026-12-17-plugin-capabilities-plan.md:188`).
7. **Audit visibility.** Without an app surface the owner may think nothing was recorded. The demo and the report must say where to read it (Gap 1).
8. **Timing in WebView2.** The UI Automation spec depends on the model's wording. The facts it asserts come from the database and the chat DOM, not the reply text.

## Out of scope

- A screen for the audit trail, or an ask UI for grants (plan step w2 UI part).
- `network`, `fs`, `native`, `secrets` and `mcp_servers` use. They are not enforced (`docs/PLUGIN_CAPABILITIES.md:109`).
- `replace_seam` and `replace_prompt`.
- Worker isolation (w9) and the native bridge (w8).
- A marketplace or `self_edited` copy of the sample, except the path-row fixture in tests.
- Any change to core hooks, the dispatcher or `builtin:secret_scrub`.
- A new public API for the sample's data (`api` stays `none`).
- Tablet and mobile layout.

## Open questions

1. **Close the two audit gaps now?** Gap 2 (`plugin.audit` has no scope row, so any `events:read` caller may read it) and Gap 3 (the stale `denials()` doc line) are small. Recommended default: fix the doc line inside s10; open a separate issue for the scope row, with a guard test, and do not block the sample on it. Do not add an audit screen.
2. **Should the tool's own stored record be scrubbed, or only the result the model reads?** Recommended default: only the result. The hook scrubs what enters the context. The tool stores what it was given, and the stored text is not a model input. The sample's test pins this and the docs say it (`docs/SECRETS.md:85` already says stored text keeps the value-based scrub only).
3. **Subscribe to a core topic?** Recommended default: no. The sample subscribes only to its own `plugin.capability-sample.*`. A core topic subscription is proven by `tests/host/PluginEvents.test.ts` already.
4. **On by default in `config/plugins.desktop.yaml`?** Recommended default: no. The two rows are present with `enabled: false`, tests and the live script turn them on through a plugins-file override. The owner can turn them on in the Plugins tab to see them. This avoids shipping noise and avoids an evidence-gate row for a demo tool description. If the owner wants it on, add the report and the row first.
5. **The service key of `ctx.pluginEvents`.** `docs/PLUGINS.md:62-77` shows `ctx.pluginEvents` with no `inject` for it. Recommended default: s4 confirms in the kernel whether the plugin must inject a key, and copies what `tests/host/PluginEvents.test.ts` does.
6. **Is `.claude/skills/` writable by an agent?** Recommended default: yes (the other skills are there and it is not in `PROTECTED_PATHS`). The owner reviews the skill text, since a skill is model-facing instruction text.
7. **Golden id and tier.** Recommended default: `G65`, tier `fast`, fake only. The live script stays opt-in and outside the golden run.
8. **One package or two?** Recommended default: one package with two modules (`Sample` and `Probe`), so one skill example points at one place. Two packages would give a cleaner boundary but double the registration rows.

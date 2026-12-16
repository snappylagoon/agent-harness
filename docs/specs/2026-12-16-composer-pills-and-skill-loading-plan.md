# Composer pills and automatic skill loading

Status: Plan, written against `dev` at `a820fd6e` (2026-12-16). Not built. Based on four read-only reviews of the composer, the host skill path, the tool and wire contract, and the T3 Code and Orca composers.

## 1. What the user asked for

1. Picking a skill in the `$` or `/` menu with Enter puts a **pill** in the text. It does not send or run anything. The message goes out on the next Enter with the menu closed.
2. One pill model for skills, `@` file and folder references, image attachments, and other kinds later (T3 Code and Orca do this).
3. When the host checks a sent message for skills, it loads the skill **and its tools** automatically.
4. Compare the current state machines with the ones needed.

## 2. What is true today (verified in code)

- A skill pick inserts the plain text `$name ` and closes the menu (`chat/PickerState.ts:253-259`, `chat/usePicker.tsx:173-179`). Enter on that pick is consumed by the menu and does not send (`ComposerPickerAnywhere.test.tsx:104-114`). The next Enter sends the text.
- Enter **does** send straight away in three cases: the skill list is still loading, failed or empty (no row is highlighted, so Enter falls through to send); the user typed `$name ` with a trailing space; the menu was dismissed with Esc.
- The only inline pill is `[Image #N]` (`editor/Pills.ts`). It is plain text in the draft, drawn by a `MatchDecorator` and `Decoration.replace`, with `atomicRanges`. A `$skill` and an `@path` are plain text with no pill, in the editor and in the sent transcript.
- The host reads `$name` from the sent text (`packages/sessions/src/Commands.ts:111-190`, `SessionQueue.ts:168-196`). It appends `[Skill: name]body[/Skill]` (max 5 skills, 20,000 characters). It loads **no tools**. An unknown name stays text, silently. The only record is the observe-only hook event `user_prompt_expansion`. There is no transcript event.
- A skill declares no tools that the host reads. `allowed-tools` is recorded and never enforced (`config/skills/README.md:41`, and the decision in `docs/specs/2026-12-15-tool-groups-and-skill-references-plan.md`). One hard-coded map (`SKILL_TURN_TOOLS`, `packages/core/src/BrowserTools.ts:5`) gives the `browser-requests` skill its `browser_*` tools. The `agha-*` skills name tools in prose only; `mcp_install` is not in the orchestrator's tool list.
- A request can only **narrow** the agent's enabled tools; a tool outside the list fails with `tool_not_enabled` (`packages/agent/src/tools/Contract.ts:264`, `Turn.ts:157-160`).
- On-demand tool loading exists for MCP tools only (`load_tools`, `selectTools`, `AiToolsLoaded` records in `packages/agent/src/Catalog.ts`, `records/Catalog.ts`). The loaded set is rebuilt from the transcript, so a retry or fork gets it back.
- The send call `turns.start` has no typed field for skills or files (`packages/protocol/src/methods/Turns.ts:30-45`). `turns.steer` shares the same params. The params object is strict.

## 3. State machines: current

### 3.1 Picker (composer)

| State | Event | Guard | Next | Effect |
|---|---|---|---|---|
| Closed | text changed | `detectTrigger` finds a token | Open | list loads |
| Open | Esc | none | Dismissed | token stays text |
| Open | caret leaves token, blur | none | Closed | none |
| Open | Enter or Tab | a row is highlighted, no IME | Closed | insert `$name ` text; key consumed |
| Open | Enter | **no row** (loading, failed, empty) | Open | key falls through: **message is sent** |
| Closed or Dismissed | Enter | none | Closed | message is sent |

### 3.2 Host skill resolution (implicit)

`Typed -> Scanning -> {Known -> Expanded | Truncated, Literal} -> Stored -> Turn`. Tools are never touched on this path.

## 4. State machines: target

### 4.1 Picker, a pick makes a pill

| State | Event | Guard | Next | Effect |
|---|---|---|---|---|
| Open, row highlighted | Enter or Tab | no IME | Closed | insert the token text and a space as one user edit; the editor draws it as a pill; **nothing is sent** |
| Open, **no row** | Enter | none | Open | **key is consumed**; the loading, failed or empty row stays; nothing is sent |
| Open | Esc | none | Dismissed | token stays text |
| Closed | Enter | pill or text in box | Closed | send (3.3) |

### 4.2 Pill lifecycle (one machine for every kind)

States: `Text` (a token shape that is not a valid reference), `Pill` (valid), `Unavailable` (shape is valid, the thing is gone).

| State | Event | Guard | Next | Effect |
|---|---|---|---|---|
| Text | text changed | token at word start, followed by space or end, and the catalogue knows it | Pill | draw widget |
| Text | catalogue loads | same guard | Pill | draw widget |
| Pill | catalogue loads | thing no longer exists | Unavailable | muted widget; send still allowed; host skips it |
| Pill | catalogue fails | none | Pill | keep drawing; no validation |
| Pill | Backspace or Delete next to it | no IME | gone | whole token removed (atomic) |
| Pill | caret moves | none | Pill | arrows skip it in one press |
| Pill | paste or undo | token text restored | Text, then Pill | re-parse by the same rule |
| Any | IME composing | none | unchanged | no pick, no delete |

The token stays the text form. The pill is a view over the text. The text is the single source of truth (T3 Code and Orca both do this).

### 4.3 Send

`Pill list is built from the text at send time -> keep only valid pills whose token is still in the text -> references[] + text -> turns.start`. The textarea fallback builds the same list from the plain `$name` and `@path` tokens with the same pure function, so both editors send the same thing.

### 4.4 Host: references for a turn

| State | Event | Guard | Next | Effect |
|---|---|---|---|---|
| Received | message with references and text | none | Normalise | merge typed references with the text scan, by id, first seen first, dedupe |
| Normalise | per reference | kind unknown | Ignored | listed in `ignored_references` in the result; send does not fail |
| Normalise | per skill | unknown or `userInvocable` false | Skipped | recorded as `unresolved` |
| Normalise | per skill | known | Loaded | append `[Skill: n]` body (same limits) |
| Loaded | skill declares tools | rule in section 6 allows | ToolsLoaded | `selectTools`, `AiToolsLoaded` record with `by: "skill"` |
| Loaded | tools missing, disabled, or refused by deny rule | none | ToolsPartial | listed in the record; turn runs |
| ToolsLoaded, ToolsPartial, Loaded | next | none | Recorded | typed event `skill.loaded` (name, size, tools added) |
| Recorded | turn starts | none | Turn | tools in the request |
| Turn | retry, regenerate, resume | none | Turn | set rebuilt from the transcript records, idempotent |

A steering message and a queued message use the same path. A delegate turn inherits nothing; it loads only what its own message names. A tool that needs approval still asks.

## 5. Pill model

- **Wire text does not change.** Skills stay `$name`. Files and folders stay `@path` (quoted when it holds spaces, `MentionSyntax.ts`). Images stay `[Image #N]`. Old drafts, the CLI, the textarea and the host text scan keep working.
- **A pill is a view** drawn by one `MatchDecorator` over all three grammars, with a per-kind registry row: icon, color token, accessible prefix, validity guard, label (a skill label is its name; a file label is its base name). A new kind is one row.
- **Rules (from T3 Code and Orca):** a token becomes a pill only at a word start and when followed by space or end (so `$20k`, `a$b`, `@scope/pkg` stay text); a hand-typed valid token becomes a pill the same as a picked one; one tokenizer serves the widgets, the send path and the draft restore; Backspace removes the whole pill; no pick or delete during IME composition.
- **Controller:** add `pills(kind?)` returning `{kind, id, label, from, to}`, and `removePill(range)`. The picker keeps inserting text, so no `insertPill` is needed.
- **Sent transcript:** render the same chip component for skills and files in the user message, with a tooltip.
- **Not copied:** T3 Code's context envelope and records map (terminal output, selections). Add them when a kind needs a payload.

## 6. Decision needed: may a skill grant tools?

Today a skill cannot grant tools, and the 2026-12-15 plan recorded that as a decision. Two options:

- **A. Never widen.** A skill pill loads the body. Its tools become callable only if the agent already enables them. Small, and safe. It does not give the user what they asked for in most cases (`mcp_install` is not enabled for the orchestrator).
- **B. Limited grant (recommended).** A skill declares its tools in the existing `allowed-tools` frontmatter. A pill the **user** picked makes exactly those tools callable for that turn. Conditions: the tool exists in the registry; no deny rule refuses it; the approval mode still applies (`mcp_install` is `Delete` access, so it always asks); the grant lasts one turn and is rebuilt on replay; a skill the model loads on its own grants nothing. This reverses the 2026-12-15 decision for user-picked skills only, so it needs the user's yes.

Either way the host writes a `skills`/`tools_loaded` record and a typed event so the transcript shows what was loaded.

## 7. Wire contract

Add an optional `references: [{kind, id, label?}]` to `startParams` in `packages/protocol/src/methods/Turns.ts` (covers `turns.start` and `turns.steer`). `kind` comes from a new enum `ContextReferenceKind` in `packages/core/src` (`skill`, `file`, `folder`, `image`). Why typed and not only text: text cannot tell a pill from a typed `$word`, paths hold spaces, and each kind needs another action. The params object is strict, so a new client against an old host is refused: say so in the CHANGELOG ("Added", Unreleased), `PROTOCOL_CATALOGUE.md` and the regenerated `openapi.json`. An unknown `kind` on a new host is ignored and reported. The demo backend (`apps/agent-harness-app/src/demo/Backend.ts:1075-1100`) mirrors the field.

Per kind, in the host: `skill` loads as in 4.4; `file` and `folder` are recorded and the text stays as typed (the agent reads them with its file tools, as today); `image` keeps its attachment path.

Regenerate and edit-and-regenerate copy the user message and its `options`. The stored text already holds the skill bodies, so a replay is the same. The references list is stored with the request `options` so a retry that rebuilds the tool set still knows the skills.

## 8. Evidence gate

The wrapper text `[Skill: …]` and the line "Skill mentions were limited" are guarded fixed text. This plan does not change them. A new fixed note such as "tools unavailable: …" would need a benchmark report in `docs/specs/reports/` and a row in `tests/guards/evidence-gate.json` first. The plan puts missing tools in a record and an event, not in model-visible text.

## 9. Steps

| Id | Step | Depends on | Proof (golden steps only) |
|---|---|---|---|
| pl0 | Wire: `references` field, `ContextReferenceKind`, CHANGELOG, catalogue, `openapi.json`, demo mirror | none | G00-typecheck, G00-docs, G00-guards, G00-unit (scoped tests) |
| pl1 | Host: merge typed references with the text scan, dedupe, `ignored_references`, `unresolved` record; the `skill.loaded` event kind | pl0 | G00-unit with a `ScriptedGenerator` test in the style of `tests/host/SkillMentions.test.ts` |
| pl2 | Host: skill tool loading per section 6 (option chosen by the user), `AiToolsLoaded` with `by: "skill"`, replay test | pl1, decision | G00-unit; no existing test proves tool loading, so add one |
| pl3 | Editor: reference pills for `$` and `@` (registry, validity facets, `pills()`, `removePill`), tests | none | G00-app, G00-unit scoped |
| pl4 | Picker: consume Enter when no row is highlighted; tests for each case in 4.1 | none | G00-app |
| pl5 | Send: build `references` from pills (CodeMirror) or tokens (textarea) with one pure function; the call carries them | pl0, pl3 | G00-app |
| pl6 | Transcript: skill and file chips in sent messages; the `skill.loaded` row | pl1, pl3 | G00-app |
| pl7 | Docs: `docs/COMMANDS.md`, `docs/APP.md`, `docs/EDITOR.md`, `docs/PROTOCOL.md`; browser proof in headless Edge (pill after pick, Enter does not send, Backspace removes, send carries references) | all | G00-docs; proof report |

pl0 to pl2 (host) and pl3 to pl4 (editor) can run in parallel. The live steps (G07, G30, G41, G60a to G60c) need credentials and stay pending for the user.

## 10. Open questions

1. Option A or B in section 6 (recommended: B).
2. Should `@file` and `@folder` pills also add the file to the turn's context (a size-capped excerpt), or stay a label with the agent reading by tool? Recommended: label only, for now.
3. A pill for a skill that is **disabled or missing at send time** (Unavailable): send anyway and let the host skip it (recommended), or block the send with a notice.

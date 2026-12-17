# Composer pills and automatic skill loading

Status: Built, except the real desktop proof (2026-12-17; the report is [reports/2026-12-17-composer-pills.md](reports/2026-12-17-composer-pills.md)). Built: pl0 (wire `references`, `ContextReferenceKind`), pl1 (host merge of typed references, `ignored_references`, `skill.loaded`), pl1b (skill body as its own sourced text part), pl2 (deferred tools a skill names are loaded with `AiToolsLoaded` by `skill`, `skill.tools_checked`, never a grant), pl3 (reference pills in the editor), pl4 (picker Enter rules), pl5 (send carries `references`), pl6 (transcript chips and the `skill.loaded` row), pl8 (compaction re-attaches skill bodies), pl9 (skill roots from dsh, agents, codex and antigravity). pl10: the spec file `tests/e2e/ComposerPills.webview2.ts` is written. pl7: the docs are done. Pending: the live run of the desktop spec, which needs a person to sign in to AWS SSO. Section 11 holds the evidence from five other harnesses and the revised recommendations. Based on four read-only reviews of the composer, the host skill path, the tool and wire contract, and the T3 Code and Orca composers.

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

## 6. Decision needed: may a skill grant tools? (superseded by section 11: the evidence changed the recommendation)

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
| pl2 | Host: skill tool loading per section 11 (load deferred tools; ask before enabling others; never a silent grant), `AiToolsLoaded` with `by: "skill"`, replay test | pl1, decision | G00-unit; no existing test proves tool loading, so add one |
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

## 11. Evidence from five harnesses, and the revised decisions

Ten read-only reviews (two per harness): pi (`references/pi-mono`), DeepSeek Harness `dsh` (`references/deepseek-harness`), Codex, Claude Code, and DeepSeek TUI (`references/deepseek-tui`; a different project, used only for comparison).

### 11.1 Skills

| Harness | A picked skill grants tools? | How a user pick reaches the model | Unknown skill at send | Body after compaction |
|---|---|---|---|---|
| pi | No. `allowed-tools` is parsed and ignored | text wrapper `<skill name location>` in the user message | passes through as text, no notice | not handled |
| DeepSeek Harness | No. No `allowed-tools` field. Tool limits come from per-scope allow and deny lists | menu inserts literal `/name `; the host injects a **separate** user message with a typed source `{kind: skill-invocation, name}` | silent prose, no error, no chip | can be summarized away; only the catalog is re-published |
| Codex | No. Only an optional MCP dependency: it waits for the server, and asks the user before installing | **typed** `UserInput::Skill{name, path}`; the host injects the body as a separate recorded item | silently dropped; a warning event if the file cannot be read | dropped |
| Claude Code | `allowed-tools` pre-approves the listed tools (no prompt) until the next user message. It does not make other tools appear; deny rules and the classifier still win | one message in the transcript | "Unknown command" error with a hint | re-attached, 5k tokens per skill, 25k in all, newest first |
| DeepSeek TUI | No | slash pick: text in the user message; `$name` in text: a separate internal message | slash: typed error with names; `$name`: skipped silently | probably summarized |

### 11.2 Composer and references

| Harness | Editor | Skill pick | File reference | Sent form | Enter with a menu open |
|---|---|---|---|---|---|
| pi | TUI editor | plain text | plain path text | string only | Enter picks; sends only for a `/command` menu; stale menu swallows Enter |
| DeepSeek Harness | Lexical | literal `/name` text, styled by a scan | **atomic chip** (file, folder, session); the codec turns it into `@path` text | text, plus uploaded files and images as typed parts | pick the highlight; no-op while refining; submit when nothing is highlighted |
| Codex | TUI textarea with atomic elements | **atomic element** `$name` plus a binding | plain text path | typed list: `Text` with element ranges, `LocalImage`, `Skill{name,path}`, `Mention` | Enter picks the row; with no row, Enter sends |
| Claude Code | terminal; VS Code has chips | plain text | the client reads the file and attaches the content (25k tokens, 256 KB caps) | text, plus typed image blocks in the SDK | classic: Enter needs an arrow-picked row; fullscreen: no row highlighted, so Enter sends |
| DeepSeek TUI | plain string | plain text | inlined into the text at send, with caps; a typed side record is kept for inspection | one string plus images | the `@` menu: Enter inserts and never sends |

### 11.3 Revised decisions (replaces section 6 and answers the open questions)

1. **Tools from a skill: never a silent grant.**
   - No harness lets a skill make a tool appear. Claude Code, the one that grants, only skips the prompt for tools that already exist. My option B ("a user-picked skill makes its tools callable") would go further than all five harnesses. Dropped.
   - What the host does instead, for a skill that names tools (read from `allowed-tools`, as a "needs" list): (a) a tool that is enabled but deferred (the MCP on-demand case) is **loaded for the turn** with `selectTools` and an `AiToolsLoaded` record; this does not widen anything, so it matches the "load its tools automatically" request; (b) a tool that is not enabled, disabled, or missing gets a **visible warning event** with the names, and the turn runs; (c) later, an optional Codex-style question "Enable these tools for this session?" with an approval card; never automatic.
   - Approvals and deny rules stay above all of this.
2. **File references: label only.** The agent reads files with its file tools (pi, Codex and DeepSeek Harness do the same). The reference still travels as a typed `{kind: file|folder, id: path}` so the host can later add content, show it in the transcript, or apply deny rules, without a new wire change. Check that the path exists before drawing a chip in the transcript (DeepSeek Harness).
3. **Skill missing at send time: warn, do not block.** The composer draws the pill as Unavailable before send. The host records the reference as `unresolved` and writes a visible warning event ("skill x was not found and was not loaded"), then the turn runs. All five harnesses fail silently or only for the model's own call; Codex's warning event is the pattern to copy.

### 11.4 Changes to the plan from the evidence

- **Separate record for the skill body.** DeepSeek Harness, Codex and DeepSeek TUI keep the user's message plain and store the injected body as its own record with a typed source `{kind: skill, name}`. Today our host appends the body into the stored user message. Move it to a separate record (same `[Skill: …]` wrapper text, so the evidence gate is not touched). The transcript reads the typed source and shows a chip; no regex on text. New step **pl1b**. Built (host): the body is a text part with `source: {kind: skill, name}` after the typed text; see docs/COMMANDS.md, "Skill mentions".
- **Compaction keeps the skill body.** Only Claude Code does this (5k tokens per skill, 25k total, newest first). Codex, DeepSeek Harness and pi lose it. New step **pl8**, after pl6.
- **Enter rule (DeepSeek Harness and Codex):** a highlighted row is picked and nothing is sent; while the list is loading, Enter is a no-op; when the list is ready and has no row (empty or failed), Enter sends the text as typed. This refines section 4.1 (which consumed Enter for loading, failed and empty alike).
- **Triggers (Codex):** `$` rejects shell-like tokens (`$HOME`, `$1`); an `@` token under the caret wins over `/`; `/` mid-text only after a space and only for known names (Claude Code).
- **Offsets (Codex):** never use byte ranges on the wire; use UTF-16 offsets, because the app is TypeScript.
- **Typed list:** only Codex has one (`Skill`, `Mention`, `LocalImage`). Our `references` list goes one step further; the host must not trust text that merely looks like a reference (DeepSeek TUI warns that lexing text at send is lossy).
- **Chip identity:** DeepSeek Harness chips are not keyboard-selectable, so arrows and Backspace step over them in one move; Claude Code and DeepSeek TUI had many Enter and chip bugs with plain-text placeholders. Our CodeMirror `atomicRanges` pills fit the good pattern.
- **Draft:** DeepSeek Harness loses draft attachments on reload. Our draft stores the token text, so pills come back; images need the file bytes, which already live in the host box.

### 11.5 Updated steps

| Id | Change |
|---|---|
| pl1b (new) | Host: store the skill body as a separate record with a typed source; the stored user message stays as typed. Depends on pl1. |
| pl2 | As in 11.3 item 1 (a) and (b); (c) stays out of scope until asked for. |
| pl4 | Enter rule as in 11.4. |
| pl8 (new) | Compaction re-attaches the newest skill bodies within a budget. Depends on pl1b. Optional. |

## 12. Added steps: more skill roots, and a real desktop proof

### 12.1 pl9: list skills from more harness folders

Today `claudeSkillRoots` (`packages/plugin-skills/src/Directory.ts`) reads only `~/.claude/skills`, `<project>/.claude/skills` and, with `nested`, the ones below the project. `shadowSkills` keeps the first skill of a name and names the loser in `shadowed`. The step extends the same mechanism. It adds no new service.

| Source | Project roots | Person roots |
|---|---|---|
| Claude Code | `.claude/skills` (as today) | `~/.claude/skills` (as today) |
| DeepSeek Harness (`dsh`) | `.dsh/skills` | `~/.dsh/skills` |
| Shared standard | `.agents/skills` (also Codex, in each folder from the project up to the repository root) | `~/.agents/skills` |
| Codex | `.codex/skills` | `$CODEX_HOME/skills` (default `~/.codex/skills`) |
| Antigravity | `.agents/skills`, and the older `.agent/skills` | `~/.gemini/config/skills`, and the older `~/.gemini/antigravity/skills` |

Rules:
- One option, for example `external: { home, project, codexHome, nested, sources }`, replaces nothing. `claude` keeps working.
- Order of precedence (first wins): the explicit `directory` and `directories`, then project roots (`.dsh`, `.agents`, `.agent`, `.claude`, `.codex`), then person roots in the same order. A name collision names the loser in `shadowed`, with the folder that won.
- Every root is read-only: `skills.put` never writes there, and `origin` says where the skill came from (new values `dsh`, `agents`, `codex`, `antigravity`, besides `claude`). Spell them once in `packages/core`, as the other wire strings are.
- A root that is missing is skipped. A symlink loop and a very large folder are bounded by the existing depth and size caps.
- The desktop app turns the sources on. The Skills tab and the `$` and `/` pickers show an origin label for each.
- Tests: one table-driven test in `tests/seams/SkillRoots.test.ts` (rows: each root alone, order of precedence, a collision, a missing root). Docs: `config/skills/README.md`, `docs/COMMANDS.md`, CHANGELOG.

### 12.2 pl10: a real desktop proof with the AWS SSO profile

This is not a swarm step. It runs after the swarm, from the main session, because it needs the person's SSO login and a paid model call (`AWS_PROFILE=apex-dev`, `LIVE=1`; `docs/GOLDEN.md`). The swarm writes the spec file only.

- File: `tests/e2e/ComposerPills.webview2.ts`, in the style of `tests/e2e/Composer.webview2.ts` (`runLiveSpec`, `launch`, `openProjectChat`). It also needs a skill fixture in the project folder, for example `.agents/skills/e2e-pill/SKILL.md` (this proves pl9 too).
- Checks, one behaviour each:
  1. Type `$e2e` in the composer, press Enter: a skill pill shows, and no message is sent.
  2. Send: the transcript shows a skill chip, and the host recorded the typed reference (read it with `app.client.sessions.transcript`).
  3. The turn ran with the skill body loaded: the model answers with a word that only the skill body holds.
- The step is registered as a golden step in the live tier. Before a run: `aws sts get-caller-identity --profile apex-dev` must work. The login is `aws sso login --profile apex-dev`, which a person runs.

### 12.3 Steps added

| Id | Step | Needs | Gate |
|---|---|---|---|
| pl9 | Skill roots, section 12.1 | none (host only) | `tests/seams/SkillRoots.test.ts` scoped |
| pl10 | The spec file `ComposerPills.webview2.ts` and its golden registration | pl3, pl4, pl5, pl1, pl9 | G00-typecheck; the spec file is written (`tests/e2e/ComposerPills.webview2.ts`, documented in docs/WEBVIEW2_TESTS.md as a pending gate, not in the golden live tier); the live run is pending, outside the swarm |

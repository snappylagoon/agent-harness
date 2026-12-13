# 04 - Program logic that lives in text (agent-harness, main d59f063)

Read-only. Scratch scripts: `.../investigations/04-enums.cjs`, `04-enums2.cjs`, `04-codes.cjs` (re-runnable with node; they read packages/*/src and tests/).
Paths below are relative to `packages/` unless they start with `tests/`. Counts are from grep/scripts on `src/` only, comments excluded, worktree `model-config` ignored.

## 0. Summary table

| Class | Meaning | Clusters | Sites (approx) |
|---|---|---|---|
| (a) harmless | text produced and consumed in one function/file, typed unions, guarded | 9 | ~900 (mostly `part.kind === "text"` on typed unions) |
| (b) FRAGILE | we write text, then parse it back (or a 2nd file parses it) | 10 | ~45 |
| (c) model/provider/CLI output parsing | tolerance needed; keep; centralise | 8 | ~40 |
| (d) duplicated magic strings | one constant/enum needed | 8 | ~230 literal sites (see 4) |
| defect found | text-handling bug | 1 | `Summarize.ts:219` |

Existing guards found: `DATA_TAGS` guard (`tests/bdd/plugins/SearchAudit/DataBlockSteps.ts:70-82`), shipped-examples-equal-built-ins
(`tests/bdd/plugins/Prompts/PromptsSteps.ts:192`), `systemOf` declared-vs-filled parameter check (`core/src/operations/Prompts.ts:184`),
source-scan style guards (`tests/core/ModelVocabularyGuard.test.ts`, `tests/core/DocModelAddresses.test.ts`). None covers the clusters below.

Grep volume (src only): `lastIndexOf|indexOf(` 37; regex literal `.test/.exec/.match` 27; `new RegExp(` 11; `startsWith/endsWith("` 39;
`message|reason|detail|text .includes(` 7; `JSON.parse(` 32; `split("\n")` as a protocol 0 (only Lines.ts:30 framing and Archive.ts:32 JSONL, both fine).

---------------------------------------------------------------------------------------------------

## 1. (b) FRAGILE: text we produce and later parse

### B1. Summary message: the kept-message lead is cut back out with `lastIndexOf` (the self-review's example)
- Producer: `agent/src/default/nodes/Operations.ts:1016` (`\n\nLeft out: ...`), `:1020-1022` (`${SUMMARY_LEAD}\n\n${result.text}${leftOut}${kept}`,
  `kept = "\n\n" + KEPT_LEAD + "\n\n" + <said> blocks`), constants `:1168-1172`.
- Parser: `summaryBody()` `:1177-1184`: `aiMessageText(message).replace(SUMMARY_LEAD, "").trim()`, then
  `body.lastIndexOf("\n\n" + KEPT_LEAD)` and `slice`, only when `record.kept.length > 0`. Caller `:991` (`previousSummary: summaryBody(previous, before)`).
- The kept messages are already structured: `AiSummarizedSchema.kept` / `keptMessages` (`:1019,1031-1033`) and are re-read from the record (`:989-991`, comment says "never parsed from its text"). Only the summary body is still parsed.
- What breaks if text changes:
  1. Edit KEPT_LEAD or the `\n\n` join in the producer only: cut finds -1, the kept `<said>` blocks go into `<previous_summary>` (told twice, grows each compaction), silently.
  2. A kept user message that itself contains `KEPT_LEAD` (it is copied word for word, `saidBlock` only defuses DATA_TAGS): `lastIndexOf` matches inside the kept block, cut lands late, kept text leaks.
  3. `.replace(SUMMARY_LEAD, "")` removes the first occurrence anywhere, including inside model text.
  4. A record with `kept.length === 0` but a summary text that mentions the lead is not cut (correct), but the rule is implicit.
- Structured replacement: add `body: string` (the model text + leftOut, exactly what follows the lead) to `AiSummarized` (`agent/src/records/Messages.ts`, schema `AiSummarizedSchema`), set at `Operations.ts:1022-1034`;
  `summaryBody(record)` returns `record.body`. Back-compat: `body` optional; when absent (stored records written before the change) fall back to today's cut. Lead/kept text then become pure presentation.
- Blast radius: 3 files (`records/Messages.ts`, `Operations.ts`, storage typedJson extension needs no migration because the extension is JSON), tests `tests/agent/Compaction.test.ts` (kept-block tests 85-200), `tests/core/Summaries.test.ts` unaffected. Add test: hostile kept message containing the lead; record with and without `body`.
- Ordering: first. Smallest, self-contained, removes the only remaining text parse in compaction.

### B2. `DATA_TAGS` vs the tag literals written in templates and prose
- List: `core/src/operations/Inputs.ts:86-99` (12 tags), regexp built from it `:102`; used by `neutral` `:113` and `escapeTags` `:116`.
- Writers (tag spelled as a literal, open and close separately; 14 code sites): `Classify.ts:77,125`; `Facts.ts:44,121`; `Inputs.ts:127` (`<said id=...>`);
  `Recall.ts:67`; `Resolve.ts:71,72`; `Summarize.ts:119,144`; `Support.ts:72`; `Title.ts:85,87`; `TurnSummary.ts:51`.
  Prose mentions (3, a model is told the tag name): `Prompts.ts:45` (`<about>`), `Prompts.ts:91` (`<previous_summary>`), `Facts.ts:109` (`<known>`).
  Plus the shipped copies `config/prompts/examples/op_title.md:11`, `op_summarize_update.md:5` (kept equal by a test).
- What breaks: a new `<foo>` block added without being in `DATA_TAGS` lets text inside it close/forge the block (prompt-injection seam; this is why the list exists).
  A renamed tag leaves the prose in the prompt describing a tag that is no longer sent (model confusion, no error).
- Guard today: `DataBlockSteps.ts:70-82` scans `core/src/operations/*.ts` + `agent/.../Operations.ts` for `<name>` or `<name id=...>` followed by `\n` / `\\n`.
  Blind spots: prose mentions (not followed by newline), `sessions/`, `plugin-*`, `agent/src/Memory.ts` (heading, not a tag), any new file outside the two globs, any tag opened inline.
- Replacement: one `block(tag: DataTag, body: string, attrs?)` helper in `Inputs.ts` (`DataTag` = union from `DATA_TAGS`), used by all 14 code sites; prose mentions
  built from `tagName("about")` template pieces or covered by the guard below. `saidBlock` becomes `block("said", escapeTags(text), { id })`.
- Blast radius: 9 core files + `Operations.ts`; tests `tests/core/Summaries.test.ts`, `tests/agent/Compaction.test.ts`, `DataBlockSteps.ts` (keep as the guard). Byte-identical output, so no test churn.
- Ordering: second (pure refactor, enables G2 guard).

### B3. Transcript line `[id] role: text` is produced in core and parsed by three other places
- Producer: `core/src/operations/Inputs.ts:178` (`[${neutral(String(id))}] ${role.value}: ${parts.join(" ")}`); `neutral` (`:113`) exists to stop text from starting a line of its own.
- Parsers: (1) `plugin-providers/src/Fake.ts:47` `/^\[([^\]\n]+)\] (?:user|assistant|system|tool):/gm` (role list hard-coded; id with `]` is not defused by `neutral`); (2) `core/src/operations/Summarize.ts:39-45` (`keepIdOf`: strips `[b1]`, `b1:`, `id b1`, first two words) - this one is model-output tolerance, see C1;
  (3) test regex `tests/bdd/plugins/SearchAudit/DataBlockSteps.ts:62`; prompts tell the model "ids in square brackets" (`Prompts.ts:79,119`).
- What breaks: a change of bracket style, role spelling (`AiRole` values) or separator: Fake provider returns "no-message" ids, `$MESSAGE_ID` scripted tests silently get wrong ids (BDD scenarios fake-model-driven), keepIdOf tolerance falls to the "first two words" path.
- Replacement: export `TRANSCRIPT_LINE = /^\[([^\]\n]+)\] (user|assistant|system|tool):/gm` built from `AiRole` values next to `transcript()` (single source), and `idsOfTranscript(text)`; Fake.ts imports it. For `]` in ids: `neutral` should also defuse `]` in the id (or ids are validated).
- Blast radius: `Inputs.ts`, `Fake.ts`, `DataBlockSteps.ts`; tests that script `$MESSAGE_ID` (tests/bdd/features/fake/*) unchanged.
- Ordering: third.

### B4. Tool-output truncation marker: two producers, one parser
- Producers: `agent/src/tools/Content.ts:60`, `agent/src/tools/Hosted.ts:63`, both `\n[truncated: N more characters]`.
- Parser: `agent/src/tools/Overrides.ts:105` `TRUNCATED = /\n\[truncated: \d+ more characters\]$/`, used `:162` to split the marker off before regex-redacting non-JSON output.
- A second, different marker for the same idea: `core/src/operations/Inputs.ts:144` `…[N more characters not shown]`, quoted in two prompts (`Prompts.ts:77,110`).
- What breaks: change one producer: redaction of truncated non-JSON output then includes the marker in `body`, or a field cut at the end can be un-redacted (the regex needs `(?:"|$)`): privacy-relevant, silent.
- Replacement: `agent/src/tools/Truncation.ts` exporting `truncatedNote(n)`, `TRUNCATED_NOTE` regex built from the same format, and `cutText(text, limit)`; both producers and Overrides import it. Better: tools return `{ output, truncated: number }` and the note is appended at the edge; redaction reads the number.
- Blast radius: 3 tool files + Overrides; tests `tests/agent/*` that assert the marker (grep `truncated:` in tests). Ordering: fourth (privacy-adjacent, small).

### B5. Reload failure stage by message prefix
- Producer: `kernel/src/reload/Bundle.ts:80,84` throws `new Error("build failed: ...")`.
- Parser: `kernel/src/reload/Reloader.ts:78` `message.startsWith("build failed") ? "build" : "load"` (also `pluginOf` throws `load failed: ...` at `:70`, unused as a key).
- Break: rewording the message flips `stage` to "load" in reload reports (`tests/bdd/plugins/Reload*`, `ReloadSteps.ts`).
- Replacement: `class ReloadError extends Error { stage: "build" | "load" }`; `failure()` reads `error.stage`. Blast: Bundle.ts, Reloader.ts, Reload BDD. Ordering: fifth (3 lines).

### B6. Trace object keys: written with `-`, parsed by `split("-")`/`indexOf("-")`
- Producers: `sessions/src/Trace.ts:576` (`<prefix><writer>-<bucket>-<NNNNN>.jsonl`), `:598` (`<writer>-events.jsonl`), `:605` (`<writer>-events-<NNNNN>.jsonl`).
- Parsers: `objectOrder` `:708-712` (`endsWith(".jsonl")`, `split("-")`, `pieces[len-2] === "events"`), `readTrace` `:753-760` (`indexOf("-")` => writer = text before the first dash, bucket = first piece after).
- Break: `TraceSettings.writer` (`:76,93`) is an unvalidated string; a writer containing `-` (e.g. `runtime-1`, `api-eu`) makes writer = "runtime", bucket = "1" and the stream merge groups/sorts wrongly (`readTrace` ordering by `seq`) with no error. Only `api`, `harness`, `sweeper` are used today.
- Replacement: `traceKey({writer,bucket,part})` / `parseTraceKey(key)` pair in `Trace.ts` plus `z.string().regex(/^[a-z0-9]+$/)` on `writer`; or move metadata out of the key (manifest has the span rows: `uow.traces`). Blast: Trace.ts only, plus `TurnEvents.ts:269` (writer "sweeper"); tests `tests/sessions/*Trace*`. Ordering: sixth.

### B7. Trace node ids `<kind>:<...>` rebuilt by template literal
- `plugin-trace/src/Builder.ts`: 21 template sites; `tool_call:${turn.id}:${callId}` is written 4 times (`:135,299,326,349`) + 2 more with other variables (`:438,458`), `approval:...` 3 (`:297,308,472`), `tool_result:...` 2 (`:347,519`), `summary:${ref}` 2 (`:215,242`); prefix literals duplicate `TraceKind` values (`:12-28`).
- Break: nodes link by `parentId` equal to a string rebuilt elsewhere; a typo or a changed key shape orphans a node (the root-of-trace check at `:519` already reconstructs an id to test membership). Nothing parses the id back today, so this is (d) with (b) flavour.
- Replacement: `nodeId(kind: TraceKind, ...parts: string[])` in Builder.ts + typed helpers (`toolCallId(turnId, callId)`); one place to change. Blast: Builder.ts; tests `tests/bdd/plugins/*Trace*` assert on ids (use the helper). Ordering: seventh.

### B8. CLI result kinds: free string, then `cli_${kind}` code, then a mapping table
- `agent/src/harness/cli/Events.ts` (`AiCliResult.kind: string`, doc: "in the binding's own words"). Producers of kind: `harnesses/src/bindings/ClaudeCode.ts:58-61,476-478` (`error_max_turns -> "max_turns"`, `error_max_budget_usd -> "budget"`, `terminal_reason`, `"completed"`, `"error"`), `Codex.ts:282` (`turn_failed`), `:310` (`completed`), `Pi.ts:397,406`.
- Consumers: `harness/cli/Normaliser.ts:300,314` compare `result.kind === "max_turns"|"budget"`; `:330` builds `failure(\`cli_${result.kind}\`, ...)`; `records/Cause.ts:336-348` maps `cli_*` literals (including `cli_budget`, `cli_max_turns`, which are unreachable: Normaliser intercepts those first); `Cause.ts:414` falls any other `cli_*` to `internal_error`.
  Also `Normaliser.ts:309,323` write `cli_result: "error_max_turns"` / `"error_max_budget_usd"` again (the Claude spellings, duplicated from `RESULT_KINDS`).
- Break: a binding that spells the budget kind differently becomes `cli_<x>` => `internal_error` instead of `budget_cost` (wrong cause category, wrong retryability) with no failing test; renamed `cli_*` codes in Harness.ts (`:211,218,223,256,317,321,344,353,433`) are mapped only by name.
- Replacement: `AiCliResultKind` enum (`Completed, MaxTurns, Budget, ApiError, Failed, NoResult`) in `Events.ts`; bindings map their wire spelling to it (ClaudeCode `RESULT_KINDS`); Normaliser switches on it; `cli_*` codes become members of `AiCauseCode`-adjacent `CliCode` const object used by both `Harness.ts` and `Cause.ts FROM_CODE` (compile-time exhaustive `Record<CliCode, AiCauseCode>`).
- Blast: Events.ts, Normaliser.ts, 3 bindings, Harness.ts, Cause.ts; tests `tests/agent/harnessSupport.ts`, `tests/bdd/plugins/Harnesses*`. Ordering: eighth.

### B9. `AiCallError.code`: free string, mapped to causes by name
- `core/src/Errors.ts` (`code: string`); producers: 332 literal sites / 146 distinct strings across `core`, `agent`, `sessions`, `storage`, `plugin-providers` (script `04-codes.cjs`; `custom`/`asc` etc. in its output are false positives, and many `SessionRefused`/`SessionNotFound` codes are an API vocabulary, not AiCallError).
- Consumer: `agent/src/records/Cause.ts:300-399` (`FROM_CODE`: 58 keys, + `FROM_CODE_LOOP` 11) and `codeOfError` `:405-421` (`startsWith("cli_")`, `endsWith("Exception")`, then `BY_KIND`).
- Codes produced by `core/agent` that no table knows (fall to kind default; Request => `internal_error`, i.e. reported as the loop's own bug): `invalid_output` (`operations/Call.ts:236,272`), `model_not_pulled` (`ollama/Chat.ts:427`), `http_error`/`http_429`/`http_NNN` (`ollama/Binding.ts:299`, `Chat.ts:430,...`), `malformed_frame`, `malformed_tool_input`, `stream_error`, `embedding_count`, `unsupported_model` (`bedrock/Embeddings.ts:183`), `fake_down`. `model_not_pulled` and `unsupported_model` look like request/config errors reported as `internal_error`.
- Cross-file duplicates of the same code: `invalid_request` 27 sites/13 files, `canceled` 31/22 (enums share the value), `context_overflow` 6/6, `context_window_exceeded` 5/5 (`engine/Recovery.ts:45-47` already has constants `CONTEXT_WINDOW`, `OVERFLOW`, `TRUNCATED`, but core bindings (`Converse.ts:480`, `Chat.ts:437`) and `Streaming.ts:389` spell them out).
- Replacement: `core/src/ErrorCodes.ts`: `export const AiErrorCode = { InvalidRequest: "invalid_request", ContextOverflow: ..., InvalidOutput: ..., ... } as const`; producers import it; `FROM_CODE` becomes `Partial<Record<AiErrorCode | ProviderCode, AiCauseCode>>` with a test that every `AiErrorCode` value is a key or deliberately in a `DEFAULT_BY_KIND` allow list.
- Blast: ~35 files (mechanical), `Cause.ts`; tests `tests/agent/Records.test.ts` plus any asserting `.code` literals (tests/core: 50+). Ordering: ninth (large, mechanical; do after the guard exists so new literals stop growing).

### B10. Fake provider reads fact ids from `{"id":"` at line start
- Producers: `core/src/operations/Recall.ts:65`, `Resolve.ts:67` (`JSON.stringify({ id, kind, statement })`, key order is the contract).
- Parser: `plugin-providers/src/Fake.ts:56` `/^\{"id":"([^"]+)"/gm`.
- Break: reordering the object keys, adding a field before `id`, or pretty-printing makes `$FACT_ID` = "no-fact" in scripted tests; test-support only. Replacement: `factLine(id, kind, statement)` + `FACT_LINE` regex exported from the same module. Ordering: tenth, optional.

### (b-low) Logfmt turn-end line
- `sessions/src/TurnCause.ts:310` `console.warn("turn ended: cause=<code> k=v ...")`; consumer is Loki `| logfmt` outside the repo; values are not quoted (`source`, `run_ref` with a space break the parse); the doc comment `:26-27` is the only spec and no test pins it (`grep -rn "turn ended" tests` finds nothing).
- Replacement: `logfmt(fields)` helper that quotes values with spaces/`=`, plus a one-line test of the exact line. Non-blocking.

### Defect found while reading (text handling)
- `core/src/operations/Summarize.ts:219`: `/^s/.test(rule)` (letter "s") was meant to be `/^\s/` (leading whitespace). Verified with bun: `spaced("same rule")` returns `"same rule"` (no space: glued to the previous sentence in the system prompt), `spaced("  x")` gets a second space. Affects a configured `op_summarize_update` rule (config/prompts) or `updateRule` that starts with "s". One-character fix; no test covers it.

---------------------------------------------------------------------------------------------------

## 2. (c) Model / provider / CLI output parsing (keep; centralise; make tolerance uniform)

| # | Where | What it tolerates | Note |
|---|---|---|---|
| C1 | `core/src/operations/Summarize.ts:34-49` `keepIdOf` | `[b1]`, `[b1] user: ...`, `b1:`, `id b1`, quotes/parens; first two words | Only `keep_messages` is tolerant. |
| C2 | `core/src/operations/Facts.ts:136-139` (`from_messages`), `Recall.ts:73`, `Resolve.ts:79` | exact id match only; one retry then `invalid_output` | Same small-model hazard C1 fixed (copying `[id]`), not applied. Evidence for centralising: one `idOf(entry, known)` used by all four. |
| C3 | `core/src/operations/Call.ts` `jsonOf` / `parsedAs` (≈290-310) | fence or sentence around the object: first `{` to last `}`; schema errors fed back once | Fine. Exported (`jsonOf`); a second JSON-extraction exists? no (searched). |
| C4 | `core/src/operations/Support.ts:85` `unescapedQuotes` (callers `Summarize.ts:151,169`, `TurnSummary.ts:57,67`) | double-escaped `\"` | Same 2-line repair pasted in 4 sites (a repair that lives in two operations only: Facts/Title have none). Fold into one `cleanSummaryText()` or into `structured()` option `repair`. |
| C5 | `core/src/operations/Title.ts:31-40,92-111` | strips quotes/trailing dots, word cap, newline reject | ok; `firstSentence` also used for the no-model title (`Operations.ts:279-315`). |
| C6 | `core/src/MemoryTags.ts:29`, `Facts.ts:51` | tag charset, lower-case, `normalised()` for dedupe | ok. |
| C7 | provider error text: `core/src/bindings/bedrock/Converse.ts:479` (`ValidationException` + "too long"/"context"+"exceed"), `ollama/Chat.ts:436` (`context`+`length|exceed`), `ollama/Binding.ts:294-295` ("Unable to connect", `=== "fetch failed"`), `core/src/models/Catalogue.ts:379` (`zod issue.message.includes("received undefined")`), `agent/src/records/Cause.ts:418` (`endsWith("Exception")`), `Converse.ts:449` | message sniffing is unavoidable for provider errors | Two near-copies (Bedrock/Ollama) of "is this a context overflow" and the zod-message one (`Catalogue.ts:379`) is coupled to zod wording (a zod upgrade can change it; use `issue.code === "invalid_type"` and `input === undefined` instead). |
| C8 | CLI streams: `harnesses/src/bindings/ClaudeCode.ts:305-330,336-398` (`row.type` switch; `NOISE_SYSTEM`; unknown -> `unrecognised`), `Codex.ts:274-395`, `Pi.ts:259-289`, `agent/src/harness/cli/Lines.ts` (framing), `Normaliser.ts:107-172` (switch on `AiCliEvent.type`), `Harness.ts:307` (`version.startsWith(prefix)` allow-list) | per-CLI wire formats | Well-shaped: bindings translate to the typed `AiCliEvent` union (`Events.ts`), unknowns are kept, never dropped. Only residue is B8. `<thinking>` tags (`engine/Thinking.ts:13-17`) belong here too (model output). |

Also model-output but fine: `Thinking.ts` splitter (holds back partial tags), `Overrides.ts:162-175` regex redaction of JSON-ish text (see B4).

---------------------------------------------------------------------------------------------------

## 3. (a) Harmless clusters (checked, no action)

1. `part.kind === "text"|"tool_use"|"tool_result"`, `settings.kind === "text"`, `ask.kind`, `outcome.kind === "completed"` etc.: ~250 compare sites on typed discriminated unions; TS rejects a typo.
2. Tool names: `MEMORY_SEARCH` (`tools/Memory.ts:43`), `SESSION_SEARCH/READ`, `MEMORY_READ` (`sessions/src/SearchTools.ts:54-56`) are constants; only `read_file`/`write_file` are literals inside their own definitions (`Builtin.ts:219,259`).
3. Router `SEPARATOR = "___"` (`tools/Router.ts:39`): mount names validated (`:75`), used via the constant in 3 places.
4. Cursor `position:id` base64 (`sessions/src/services/SessionHistoryRead.ts:209-224`): encode/decode in one file, validated.
5. Prompt placeholders: `$name` slots are declared in `authored(...)` and checked by `systemOf` (`Prompts.ts:196-201`); shipped examples compared to built-ins (PromptsSteps.ts:192). `config/prompts/README.md:28` describes it; consistent.
6. `MEMORY_HEADING` (`agent/src/Memory.ts:13`): produced only; `tests/agent/Agent.test.ts:415` repeats the literal on purpose.
7. `Query:/Findings:` memory save text (`Memory.ts:60`): written, never parsed.
8. Summary section headings `## Goal ... ## Next` (`Prompts.ts:59-75`): written for the model; nothing in code parses a heading (grep for `"## "` finds only Memory.ts and Prompts.ts).
9. `SessionTitleBy`/`event.by === "model"` (`sessions/src/Journal.ts:550`): compare on a typed union.

---------------------------------------------------------------------------------------------------

## 4. (d) Duplicated magic strings (wire strings spelled outside their enum)

Script `04-enums.cjs` / `04-enums2.cjs`: for every `export const X = { A: "a", ... } as const` in `packages/*/src` (63 enums), counts quoted occurrences of its values in src files other than the defining file, split into comparisons (`===`, `case`, `.includes/.has`) and other. Values that collide across enums ("failed", "canceled", "text", "pending") inflate the totals; the clusters below were read individually.

| Enum / vocabulary | Defined | Literal uses elsewhere (src) | Sites that matter |
|---|---|---|---|
| `AiAgentEventKind` (48 kinds) | `agent/src/events/Kinds.ts:45` | 44 compares + 45 other | `plugin-trace/src/Builder.ts:157-337` (11, over persisted JSON `String(e["kind"])`: untyped, so a typo is not caught by tsc); `sessions/src/Journal.ts:504-553` (13 `case`, on the typed union); `plugin-agent/src/Host.ts:69-86` (5); `agent/src/Agent.ts:997-1003` (5); `agent/src/Jobs.ts:47`; `agent/src/events/Subscriptions.ts:46-311` (about 40 `this.on("x.y")`/`onTools(["x.y"])`); `sessions/src/services/SessionFeed.ts:68` `"model.delta"`; `sessions/src/Trace.ts:50` second constant `DELTA_KIND = "model.delta"`; `core/src/generation/Call.ts:77` a third delta list. |
| `SessionTurnState` / `AiToolCallState` / `AiJobState` / `AiTurnOutcome` / `AiOutcome` (share "failed","canceled","running","pending","exhausted") | `sessions/src/records/Turn.ts:13`, `agent/src/tools/Call.ts:28`, `agent/src/tools/Jobs.ts:15`, `agent/src/records/Outcome.ts:14`, `agent/src/engine/Node.ts:51` | 19+19+17+26+18 compares (collisions) | Same words across 5 enums; mapping `OF_OUTCOME` (`Turn.ts:36-44`) is typed and fine; literals `"failed"`/`"canceled"` appear 31/29 times, mostly typed unions or DB column defaults in `storage/src/orm/mikro/Entities*.ts` (raw strings, no import of the enum: SQL/entity layer). Mid priority. |
| `AiCauseCode` (33) + FROM_CODE | `agent/src/records/Cause.ts:46` | 66 literal sites in 31 files | see B9. |
| `AiCauseCategory` | `Cause.ts:32` | 15 compares | `sessions/src/TurnCause.ts`, storage entities. |
| `SearchMode` | `sessions/src/search/Modes.ts:16` | `agent/src/tools/Memory.ts:51` `SEARCH_MODES = ["hybrid","semantic","keyword","grep","glob"]` (second copy of the list, in another package because `agent` cannot import `sessions`), `:67` literal compares, `sessions/src/MemoryLookup.ts:132`, `storage/.../Memories.ts:533` `=== "semantic"` | add `SearchMode` to `core` (or `agent`) and let `sessions` re-export. |
| Operation names | `agent/src/records/Settings.ts:32` (`AI_OPERATION_NAMES`, camelCase), `plugin-prompts/src/Defaults.ts:9-18` (`op_*`), `core/src/operations/Prompts.ts:40-163` (`op_*` names given to `authored`), `agent/src/Agent.ts:464-522` (3 spellings per call: `"factExtraction","fact_extraction"`), `Operations.ts:221-552,900,969` (`operation = "title"`, `settingsName`, `super("title")`: the same word 3 times per node class), `plugin-trace/src/Builder.ts:239` `e["operation"] === "summarize"`, `sessions/src/Around.ts:45` | ~35 sites | One `OPERATIONS` table `{ key: "factExtraction", name: "fact_extraction", promptId: "op_fact_extraction" }`. Guarded only by the examples test (prompt side). |
| `TraceKind` and node-id prefixes | `plugin-trace/src/Builder.ts:12` | 24 compares + 21 template prefixes | see B7. |
| `mcp__<server>__<tool>` naming | `agent/src/tools/Serve.ts:76`, `harnesses/src/bindings/ClaudeCode.ts:139-153`, `Codex.ts:140-144,217,359`, `harnesses/src/model-gateway/codecs/OpenAiResponses.ts:189,202` | 9 sites in 5 files, each builds or strips the prefix by template/`startsWith` | one `mcpToolName(server, tool)` / `parseMcpToolName(name)` in `core` or `agent/tools`. |
| `UsageGroup`, `SessionRequestKind`, `AiToolApproval`, `SessionState`, `AiApprovalDuration`, `SessionJobDelivery` | various | each 5-23 compares, e.g. `whenIdle: "next_turn" | "refuse"` (`sessions/src/services/SessionQueue.ts:159,226,277`) duplicates `SessionRequestDisposition`; `"redirect"` in `agent/src/engine/Graph.ts:91` `REDIRECT` and `Suspension.ts:146`, `"cancel"` `Graph.ts:97` | low risk, typed unions mostly. |
| Prompt prose naming schema keys | `core/src/operations/Prompts.ts:77-80` (`summary`, `left_out`, `keep_messages`), `:119` (`tags`), `:143-148` (`same`, `updates`, `contradicts`), vs zod keys `Summarize.ts:21-26`, `Facts.ts`, `Resolve.ts` | 3 prompts | rename of a zod key leaves prose stale; `structured()` appends the real JSON schema (`Call.ts` `told`), so the model sees both. Guard G6. |

Docs that promise strings: `docs/AGENT_LOOP.md` event table (40 rows) is hand-kept; 7 of 48 kinds are not found as backticked `kind` there (`tool.approval_accepted`, `ask.requested|answered|declined`, `permission.requested|approved|denied`; may be grouped in prose). No test ties the table to `AiAgentEventKind`. `docs/COMPACTION.md:59` describes `<said id="...">`, not guarded. `config/prompts/README.md` is consistent with code.

---------------------------------------------------------------------------------------------------

## 5. Suggested ordering (dependency-aware)

1. G1-G3 guards in "report mode" (counts baselined, test fails only on increase): cheap, stops growth.
2. B12 (`/^s/`), B1 (`AiSummarized.body`), B5 (`ReloadError.stage`): small, independent, behaviour-visible.
3. B2 `block()` + B3 `TRANSCRIPT_LINE` (Inputs.ts owns both), then B4 truncation helper.
4. B8 `AiCliResultKind` and CLI codes; B6 trace key helpers + writer validation; B7 `nodeId`.
5. B9 `AiErrorCode` (mechanical, large) once G3 exists; fold C2/C4 (`idOf`, `repair`) into `operations/Support.ts` meanwhile.
6. Event kinds: use `AiAgentEventKind.X` in `Builder.ts`, `Journal.ts`, `plugin-agent/Host.ts`, `Subscriptions.ts`, `SessionFeed.ts`; one `DELTA_KIND`.
7. Operation names table; `SearchMode` move; MCP name helper.

## 6. Guard recipes

### Quick greps (re-runnable from repo root)

```
# G1 text we parse: cuts/splits/prefix tests on message or error text
rg -n --glob 'packages/*/src/**/*.ts' '\.(lastIndexOf|indexOf)\(`|\.(lastIndexOf|indexOf)\([A-Z_]{4,}|(message|reason|detail|error\.message|failure\.message|text)\.(startsWith|includes|endsWith)\(' 
# G2 data tags written as literals (should go through block()):
rg -n --glob 'packages/**/src/**/*.ts' '<(/)?(text|conversation|background|question|known|about|previous_summary|request|facts|new_fact|kept_facts|said)( id=[^>]*)?>'
# G3 error codes as literals in producers (should be AiErrorCode.X):
rg -n --glob 'packages/{core,agent}/src/**/*.ts' 'code:\s*"[a-z_]+"|requestError\([^,]*,\s*"[a-z_]+"|refused\("[a-z_]+"|transportError\("[a-z_]+"|failure\("[a-z_]+"'
# G4 event kinds as literals outside Kinds.ts:
rg -n --glob 'packages/**/src/**/*.ts' '"(request|turn|context|model|message|tool|ask|permission|graph|operation|conversation|route|facts|memory|control)\.[a-z_]+"' | rg -v 'events/Kinds.ts'
# G5 per-enum: a value literal next to a comparison operator, for any enum in `04-enums.cjs`
node .../investigations/04-enums2.cjs "" | sort -t= -k3 -rn
# G6 any regexp that matches text we write (brackets, markers):
rg -n --glob 'packages/**/src/**/*.ts' '\\\[truncated|\\\[\(|\^\\\[|build failed|turn ended:'
```

### Guard test sketch (`tests/core/TextCouplingGuard.test.ts`, same style as `ModelVocabularyGuard.test.ts`)

```ts
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { DATA_TAGS } from "@agent-harness/core/operations/Inputs";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";

const ROOT = join(import.meta.dir, "..", "..");
const files = [...new Bun.Glob("packages/*/src/**/*.ts").scanSync(ROOT)];
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

// A baseline: a guard that only lets the count go down (existing sites are listed, not fixed).
const BASELINE: Record<string, number> = { /* "G3 error code literal": 332, ... filled from the first run */ };
function count(pattern: RegExp, only?: RegExp, except?: RegExp): number { /* sum over files */ return 0; }

describe("text coupling", () => {
  test("G2 every <tag> written around data is a DATA_TAG, and any template or prose mention too", () => {
    const names = new Set<string>();
    for (const f of files) for (const m of strip(readFileSync(join(ROOT, f), "utf8")).matchAll(/<\/?([a-z_]+)(?: id=[^>]*)?>/g)) names.add(m[1]!);
    const known = new Set<string>([...DATA_TAGS, "thinking", "br", "a", "b", "i", "code", "pre", "ul", "li", "p", "div", "span" /* html in docs strings */]);
    expect([...names].filter((n) => /^[a-z_]{3,}$/.test(n) && !known.has(n) && /_|conversation|facts|known|about/.test(n))).toEqual([]);
  });
  test("G3 error-code literals do not grow (use AiErrorCode)", () => { /* count(/code:\s*"[a-z_]+"|requestError\(...\)/) <= BASELINE */ });
  test("G4 event-kind literals outside Kinds.ts do not grow (use AiAgentEventKind)", () => {
    const kinds = Object.values(AiAgentEventKind);
    const re = new RegExp(`["'](${kinds.map((k) => k.replace(".", "\\.")).join("|")})["']`, "g");
    const hits = files.filter((f) => !f.endsWith("events/Kinds.ts")).flatMap((f) => [...strip(readFileSync(join(ROOT, f), "utf8")).matchAll(re)].map(() => f));
    expect(hits.length).toBeLessThanOrEqual(BASELINE["G4"]!);
  });
  test("G1 no new lastIndexOf/indexOf cut on a text constant, or message-prefix check", () => { /* same pattern as G1, per-file allow-list: Commands.ts, Chunking.ts, Trace.ts (to be removed) */ });
  test("G7 every produced AiCallError code is mapped by Cause.ts or listed as default-by-kind", () => { /* import FROM_CODE + AiErrorCode once B9 lands */ });
  test("G8 prompt prose names only keys the zod schema has (`summary`, `left_out`, `keep_messages`, `tags`)", () => { /* parse backticked words in Prompts.ts and compare with jsonSchemaOf(schema).properties */ });
  test("G9 docs event table lists every AiAgentEventKind", () => {
    const doc = readFileSync(join(ROOT, "docs/AGENT_LOOP.md"), "utf8");
    expect(Object.values(AiAgentEventKind).filter((k) => !doc.includes(k))).toEqual([]);
  });
});
```
Each test starts as a ratchet (baseline = today's count from the greps above) so it can land before any refactor, then the baseline is lowered as each cluster is converted; `DataBlockSteps.ts:70-82` stays as the existing G2 and is subsumed by it.

## 7. Numbers behind the digest
- (b) 10 clusters + 1 defect: B1 (1 producer, 1 parser, 3 consts), B2 (14 code + 3 prose + 2 config sites vs 12-tag list), B3 (1+3), B4 (2+1), B5 (2+1), B6 (3+3), B7 (21 template sites), B8 (~20 sites: 3 bindings + Normaliser + Harness + Cause 13 rows), B9 (332 producer literals, 146 distinct, 58+11 mapped), B10 (2+1); defect `Summarize.ts:219`.
- (c) 8 clusters, ~40 sites (C1-C8); inconsistent tolerance: 1 tolerant id reader vs 3 exact (`Facts.ts:136`, `Recall.ts:73`, `Resolve.ts:79`); `unescapedQuotes` repeated 4x.
- (d) 8 vocabularies, ~230 literal sites; event kinds 89 src literals in 9 files (44 compares), operation names ~35 sites in 9 files, `mcp__` 9 sites in 5 files.
- (a) 9 clusters verified harmless.

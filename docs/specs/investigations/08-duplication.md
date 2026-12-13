# 08 - Duplicated functionality (agent-harness @ d59f063, read-only)

Method: jscpd 4 (`--min-tokens 60`, packages + tests, node_modules/dist ignored) for textual clones; then reading and grep
for semantic duplicates; then a Bun script that imports the real repo functions and runs them on inputs where copies
disagree: `.../investigations/proof.ts` (output quoted below). Raw jscpd output: `.../investigations/jscpd/jscpd-report.json`,
per-package runs in `.../investigations/p_*/`. Step-registry scan: `.../investigations/steps.mjs`.

## 0. jscpd numbers

Whole run (packages + tests): 658 files, 107,655 lines, 131 clones, 1,591 duplicated lines = **1.48 %** (tokens 1.53 %).
By format: typescript 91 clones / 1,079 lines = 1.10 %; gherkin 40 clones / 512 lines = **5.41 %**; json 0.

Per directory (run separately, so cross-package clones are not counted here; all other plugin-* / storage-mikro-* are 0 %):

| dir | lines | clones | dup lines | % |
|---|---|---|---|---|
| packages/harnesses | 3,792 | 13 | 193 | **5.09** |
| tests/bdd | 22,773 | 69 | 817 | **3.59** |
| packages/plugin-agent | 335 | 1 | 8 | 2.39 |
| tests/sessions | 2,888 | 6 | 44 | 1.52 |
| packages/sessions | 22,291 | 18 | 233 | 1.05 |
| packages/plugin-providers | 638 | 1 | 6 | 0.94 |
| tests/agent | 4,196 | 2 | 21 | 0.50 |
| packages/core | 12,428 | 5 | 55 | 0.44 |
| packages/agent | 23,257 | 6 | 65 | 0.28 |
| packages/storage | 4,963 | 1 | 9 | 0.18 |
| packages/kernel, plugin-clock/-harnesses/-models/-prompts/-skills/-storage/-tools/-trace, storage-mikro-*, tests/core, tests/db | | 0 | 0 | 0.00 |

jscpd reads low because most duplication here is semantic (same job, different shape), not copy-paste. Section 2 is
therefore the main evidence; textual clones are in section 3. A note on jscpd paths: its output strips the leading
`packages/` / `tests/`, so `agent/Delegates.test.ts` there is `tests/agent/Delegates.test.ts`.

## 1. Divergence bugs proven (ran the real code)

Output of `bun run proof.ts` (functions imported from the repo by absolute path; the three that are private were copied
verbatim and are marked `verbatim`):

```
== tokens (len -> Recall.roughTokens [agent/records/Recall.ts:128, verbatim] vs core.roughTextTokens)
prose 43 -> 11 vs 11 | json 270 -> 68 vs 118 | cjk 80 -> 20 vs 80 | emoji 80 -> 20 vs 80
== truncation at an emoji, limit 5, text 'abcd<emoji>efgh'
shown:                       "abcd...[6 more characters not shown]"   (surrogate-safe)
Content/Hosted style slice:  "abcd\ud83d"   isWellFormed: false      (lone surrogate sent on)
TurnCause cut(limit 5, 20 chars): 13 x's + "...[truncated]"  (longer than the limit: negative slice)
== normalisation (core Facts.ts:48 verbatim vs sessions normalStatement)
"Uses Postgres."   core "uses postgres"      sessions "uses postgres."
"Prefers dark-mode" core "prefers dark mode"  sessions "prefers dark-mode"
== error classification (ollama errorFromStatus 400 vs bedrock errorFromCode ValidationException)
"Input is too long for this model"        ollama http_400           bedrock context_overflow
"the context length of 4096 was exceeded" ollama context_overflow   bedrock context_overflow
== ids:  core newId  5cfb95375b19469bbbbe9bdeb29ffd32 (32 hex)   sessions newId  a50dfd97-55d6-4592-934d-95be8672898d
== json copies of {Date, Uint8Array, undefined, NaN}
JSON.parse(JSON.stringify): {"d":"1970-01-01T00:00:00.000Z","b":{"0":1,"1":2},"n":null}   (bytes become an object)
structuredClone:            Date and Uint8Array kept; throws DataCloneError on a function
```

Bugs/drifts shown by these runs: (a) the memory-recall budget under-counts JSON/CJK/emoji text 1.7x to 4x compared with
the estimate that decides compaction (C1); (b) tool-output caps can emit an ill-formed string (C2); (c) the model is told
how to read one truncation marker only (C2); (d) the same word, `newId`, yields two id formats (C5); (e) Ollama does not
classify "too long" as `context_overflow`, Bedrock does (C6); (f) memory embedding status counts "given up" by a
different rule from the claim query (C7, by reading; not run).

## 2. Semantic clusters, ranked (risk of divergence x how often the code runs)

Ranking key: H = runs per turn / per request; M = per session or per background pass; L = test-only or startup.

### C1. Token estimation (H; divergence proven)
Copies:
- `packages/core/src/Tokens.ts:37` `roughTextTokens` (by character class: ASCII word 1/4, punctuation 1/2, CJK 1, emoji 2).
  Used by compaction (`sessions/Context.ts:28` via `roughMessageTokens`), `operations/Budget.ts:73,89`, `Summarize.ts:131,191`, CLI prompt (`agent/harness/cli/Prompt.ts:46`).
- `packages/core/src/ChunkTokens.ts` `denseTextTokens`: intentionally dearer (calibrated against nomic); layered on Tokens (intentional).
- `packages/agent/src/records/Recall.ts:128` `roughTokens` = `floor((length+3)/4)`. Used by the recall budget (`Recall.ts:154 budgeted`, `Operations.ts:596`, `Drive.ts:478`).
- `packages/harnesses/src/model-gateway/codecs/Anthropic.ts:338` `estimateTokens` = `JSON.stringify(...).length/4` for `count_tokens` (comment: "errs on the high side"; the JSON punctuation does that, by accident of the estimate).
- `packages/agent/src/tools/Content.ts:23` `*3/4` is base64 byte size, a different thing (not a duplicate).
Difference: intentional for ChunkTokens; **drift** for Recall and the gateway. Divergence input: 40 emoji or 80 CJK characters:
Recall says 20 tokens, core says 80; 270 characters of JSON: 68 vs 118. A recalled-fact budget (`maxTokens`) of 100 therefore admits
up to 400 real tokens of CJK facts while compaction then counts them at 4x.
Home: `core/Tokens.ts` (already exported as `roughTextTokens`). Signature: `roughTextTokens(text: string): number`; the gateway wants
`roughTokensOfJson(value: unknown): number` built on it.
Migration: 2 files (Recall.ts delete + 3 import sites: Operations.ts, Drive.ts, Recall.ts) + Anthropic.ts; ~5 files. Risk: medium; changes budgets for non-English
recall (more facts rejected); update the golden numbers in tests that assert recall counts.

### C2. Text truncation with a marker (H for tool output; proven)
Six implementations, five markers:
- `core/src/operations/Inputs.ts:135` `shown(text, limit)`: surrogate-safe, `...[N more characters not shown]`; the summarise/compaction prompts (`core/operations/Prompts.ts:77,110`) tell the model to recognise exactly this marker.
- `agent/src/tools/Content.ts:60` (MCP results, limit 100,000) and `agent/src/tools/Hosted.ts:63`: `\n[truncated: N more characters]`; slice, not surrogate-safe. `agent/src/tools/Overrides.ts:105` has a regex that parses this marker back, so that marker is load-bearing.
- `agent/src/tools/Sandbox.ts:65` `truncate`: `\n[truncated]` (no count), limit 20,000 (a second `MAX_OUTPUT_CHARS`, different value from Content.ts:11).
- `agent/src/tools/JobsMemory.ts:20` `jobTextCapped`: `...[truncated]`, limit 20,000.
- `sessions/src/TurnCause.ts:55` `cut`: `...[truncated]` counted INSIDE the limit; with limit < 13 the slice goes negative (shown: 13 x's for limit 5; real limits are 500/2000, so latent).
- `agent/src/tools/Builtin.ts:335`: `\n... (more)`, fetch body.
- (`core/operations/Title.ts:38` word-boundary cut and `sessions/search/Snippet.ts` two-sided snippet are different jobs; Snippet is surrogate-safe too.)
Disagreement: a tool result of 20,001+ characters ending in an emoji yields an ill-formed string (proof above) that later fails strict JSON/UTF-8
encoding (Bedrock/Anthropic request bodies); the compaction prompt does not know four of the five markers, so the summariser may
treat a cut tool result as complete. Drift (not intentional): the code-unit safety and the marker text; intentional: the limits.
Home: `core/src/operations/Inputs.ts` `shown` is the best implementation; export it from a neutral `core/Text.ts`.
Signature: `truncated(text: string, limit: number, options?: { marker?: "tail" | "inline" }): { text: string; cut: number }`
(returns the count so `Overrides.ts` and the `truncated` flags stop re-parsing the marker).
Migration: 7 files. Risk: medium (tests/bdd and agent tests assert the literal markers: `[truncated: N more characters]` appears in Overrides' regex).

### C3. Operation call assembly: prompt / model / budget / settings / redaction precedence (H)
Same sequence `withSourcePrompt(aiOperationSettings(ops, key), prompts, name)` -> `aiOperationsModelFor(ops, spec, main)` ->
`{client, caller, stop, redact, prompt, ...spec.options, settings: selectionKnobs(spec)}` is written out at:
- `agent/src/Agent.ts:541` (`Agent.operation`: direct calls, no spend cap, `given` overrides the knobs, `args` spread AFTER client/prompt/redact, so an `options.prompt` key wins);
- `agent/src/default/nodes/Operations.ts:170` (`Operation.run`: capSpent, then `argumentsFor`), `:641` (recall judge: spread order `redact, prompt, ...spec.options`), `:969` (Summarize);
- `agent/src/default/nodes/Approval.ts:329` (permission check: maps setting `permissionCheck` to source prompt `decide`);
- `sessions/src/Around.ts:63` `promptGiven` (re-derives the precedence "setting, then source, then built-in" and hands only `prompt` on to `agent.title()` which re-applies it at `Agent.ts:541`: precedence computed twice);
- `sessions/src/services/SessionMemoryResolution.ts:337-351` (judge: its own `withSourcePrompt`, **no `redact`, no `caller`, no `stop`, no spend cap**).
Differences: (1) cap check only in node variants; (2) spread order differs, so `spec.options.prompt|redact|client` is honoured in Agent.operation but
shadows the context's own in the node variants (latent: nobody sets those option keys today); (3) the resolution judge sends fact
statements to the model with the caller null and unredacted, while extraction/recall/summarise pass `step.redact` (drift or a
missing seam; I could not find a `redact` reaching `SessionEnv`). Not run; derived from the code.
Home: `agent/src/prompts/Source.ts` (next to `withSourcePrompt`) as `resolveOperation`. Signature:
`resolveOperation(ctx: { operations; modelId; prompts }, key, name?): { spec; address; args: { prompt; options; settings } }`; callers add client/caller/stop/redact.
Migration: 6 files (+ export from agent index for sessions). Risk: high-ish (every op path; the BDD op suites are good cover), benefit is the single place that can add redaction/budget to the sessions judge.

### C4. Timeout racing (M-H: every tool call)
Five copies of "Promise.race(work, timer-that-rejects) + clearTimeout in finally": `agent/src/engine/Conditions.ts:142 within`,
`agent/src/tools/Hosted.ts:50` (own `AnswerTimedOut`), `agent/src/tools/Memory.ts:269` (own `LookupTimedOut`),
`agent/src/tools/Local.ts:164 withTimeout` (also aborts a controller), `agent/src/tools/Mcp.ts:196 openWithin` (plus closes a late-arriving session).
Each defines its own error class, three map it to `AiToolErrorKind.Timeout` with different codes (`${name}_timeout`, `lookup_timeout`, `Local`'s). Plus ad-hoc timers:
`Delegates.ts:296,331`, `sessions/Trace.ts:406 TimedOut`, `ollama/Binding.ts:47 Timeout`, `JobsMemory.ts:63`. Intentional: what to do on timeout. Drift: error
types, abort wiring (only Local aborts the signal; Hosted/Memory leave the running `answer` going after the timeout).
Home: `core/src/Timeout.ts`. Signature: `withTimeout<T>(seconds: number, run: (signal: AbortSignal) => Promise<T>, onTimeout?: () => Error): Promise<T>` throwing a shared `AiTimedOut`.
Migration: 5 files. Risk: low-medium; each has direct unit tests.

### C5. Id generation (M; proven)
`core/src/Ids.ts:12` `newId()` = 32 hex (UUID without dashes) and `IdFactory` (injectable); `sessions/src/records/Init.ts:8` ALSO `newId()` = dashed UUID.
Both are imported under the same name (`sessions/Around.ts:95` takes core's; `sessions/records/Memory.ts:82`, `ApprovalAsk.ts:57` take Init's: 46 import sites).
Raw `crypto.randomUUID()` bypasses the injectable factory at `SessionEmbedding.ts:273`, `SessionMemoryResolution.ts:199,315,320,339,387,463`, `TurnCause.ts:259`, `plugin-tools/src/Runtime.ts:24`,
`Job.ts:55` (strips the dashes by hand, 12 chars). Result: the database holds both id shapes, and clusterId/turnId made with `randomUUID()` cannot be made deterministic in tests
(the tests do not control them). `JobsMemory`/`kernel/Provenance.ts:67` slice a UUID to 8 for a boot id (fine, different purpose).
Home: `core/Ids.ts`; delete `sessions/records/Init.ts newId` (keep the `Init` type). Decide one shape (dashed UUID is what the DB already mostly holds;
32-hex is what the AI client stamps). Signature: `newId(): string` stays; add `newUuid()` only if both shapes are truly required.
Migration: ~25 files (import rewiring) + a data decision. Risk: medium (the format is persisted; do NOT change the format of existing producers, only unify the source).

### C6. Provider error classification (M: every failed call)
- `core/src/bindings/bedrock/Errors.ts:5-13` and `core/src/bindings/ollama/Chat.ts:50-58`: `requestError` / `transportError` byte-identical (jscpd: 9 lines).
- `bedrock/Converse.ts:470 errorFromCode` vs `ollama/Chat.ts:422 errorFromStatus`: context overflow detection differs: Bedrock `too long` OR (`context` AND `exceed`);
  Ollama `context` AND (`length` OR `exceed`). Proven: "Input is too long for this model" is `context_overflow` on Bedrock and `http_400` on Ollama, so the
  agent's overflow recovery (`agent/engine/Recovery.ts`) never fires for it on Ollama.
- The streaming retry loop (attempts / `started` / `retryable` / `pause`) is pasted in `bedrock/Binding.ts:237-258` and `ollama/Binding.ts:124-145` (jscpd 22 lines), next to the shared `bindings/Retry.ts withRetry` that does the non-streaming half.
Home: `core/src/bindings/Errors.ts` (`requestError`, `transportError`, `isContextOverflow(message)`) and `Retry.ts` gets `streamWithRetry`.
Signature: `streamWithRetry(open: (attempt: number) => AsyncGenerator<AiStreamEvent>, o: { clock; attempts }): AsyncGenerator<AiStreamEvent>`.
Migration: 5 files. Risk: low; golden tests exist per binding. Intentional difference to keep: the HTTP status vs code vocabularies.

### C7. Embedding "give up after N attempts" (M; divergence by reading)
`sessions/records/Embedding.ts:16` `EMBEDDING_MAX_ATTEMPTS = 5` (hard ceiling), `MemoryQuery.ts:256` `maxAttempts` default **3** (max 5). Applied as
`min(maxAttempts, 5)` in `storage/.../Embeddings.ts:361,374` (claim, recordAttempt sets `state='given_up'`) and `Memories.ts:154` (claimUnembedded), but
`Memories.ts:353 embeddingStatus` counts "waiting" with the CONSTANT 5 on the `attempts` column, not the configured limit and not `state`. With the default 3: a fact that failed
3 times is `given_up` in `embedding_jobs`, is never claimed again, yet `embeddingStatus` reports it as pending (attempts 3 < 5); `Embeddings.statusCounts` (state-based, used for the other
kinds, `SessionMemoryAdmin.ts:146`) reports it given up. Two answers to "how many gave up" for the same tenant. Also the `coalesce((select attempts from embedding_jobs ...),0) < ?` subselect is spelled 3 times in `Memories.ts` (147, 352, 410).
Home: a `jobAttempts(unit)` SQL fragment plus `effectiveMaxAttempts(n)` in `storage/.../Embeddings.ts`; memory status should read `embedding_jobs.state`.
Signature: `effectiveMaxAttempts(requested: number): number` (`min(requested, EMBEDDING_MAX_ATTEMPTS)`).
Migration: 2 files. Risk: low; changes a number an admin reads. Other "N attempts" loops are different domains (storage `Begin.ts:68` busy retry with its own backoff written twice at :76 and :82; `Trace.ts:577,621` `[1,2]`; `SessionApprovals` CLOSE_ATTEMPTS; `RunTools` maxToolAttempts) and not worth sharing, except Begin.ts's twice-pasted backoff.

### C8. Visibility / scope predicates (M; equivalent today)
- `storage/.../repositories/Support.ts:66 visibilityClause` (SQL), used by Search, Sessions, Turns, Embeddings; and `sessions/src/Access.ts:88 visibilityAllows` (in code, same decision for one session). I compared them by reading: same semantics today
  (tenant AND (everything OR ownerIds OR labels)). `visibilityAllows` is referenced only by `tests/bdd/plugins/SearchQuery/SearchQuerySteps.ts` (a test oracle), so it is a useful, tested twin, not drift.
- Memory visibility is a third expression: `storage/.../Memories.ts:49 visibleTypes` + `:444-470` ($or of `sessionType in whole` / `owned + ownerId`) against `MemoryVisibility` (`sessions/records/Settings.ts:101`) and the scope narrowing; no code shares it with the session-level policy.
- Duplicate constants: `DEFAULT_KINDS` (`core/operations/Facts.ts:22`) and `DEFAULT_MEMORY_KINDS` (`sessions/records/Settings.ts:99`) both `["fact","preference","decision","procedure"]`: a new kind added to one does not reach the other.
Home: keep `visibilityClause`; add a conformance test pairing `visibilityAllows` with the SQL for the same matrix (the BDD already does one side). `DEFAULT_KINDS`: sessions imports core's.
Migration: 2 files. Risk: low.

### C9. Plain JSON copy / "make it plain data" (M)
Seven variants: `agent/harness/Replay.ts:27` (JSON), `sessions/Feed.ts:33` (JSON), `SessionAnswers.ts:94` (JSON), `SessionApprovals.ts:73` `plain` (JSON), `SessionQueue.ts:150,291` (JSON),
`services/Support.ts:296` `plain` (JSON, `undefined -> null`), `TurnRunner.ts:246` `plain` (custom `copied`: keeps bytes, NaN to null, honours toJSON), `Spec.ts:313` `plain` (Date to ISO string), `SessionResolution.ts:57` (`structuredClone`).
Proven differences: Date (JSON: string, structuredClone: Date, Spec: string), Uint8Array (JSON: `{"0":1,...}` object; structuredClone/copied: bytes), bigint (JSON throws), function (structuredClone throws).
The same repository call `turns.resolve(turnId, resolutions, now)` receives data made by `structuredClone` (SessionResolution) in one path and JSON-copied (`SessionQueue.ts:291`) in
another; `SessionResolution.ts:87` then `isDeepStrictEqual`s stored rows against a structuredClone copy, which is only sound while redirects contain no Dates/bytes.
Home: `sessions/src/services/Support.ts` (or `core/Plain.ts`): `plainData<T>(value: T, mode?: "json" | "keep-bytes"): T`; `TurnRunner.copied` is the strictest and the one the storage codec expects (comment at `TurnRunner.ts:244`).
Migration: ~9 files. Risk: low-medium (storage codec behaviour; do per call site and keep the JSON mode explicit).

### C10. Fact normalisation / comparison (M)
`sessions/MemoryQuery.ts:300 normalStatement` (lower-case + collapse whitespace; the key for journal dedupe, tombstone hashes, search collapse, recall) and
`core/operations/Facts.ts:48 normalised` (also strips punctuation; used to drop extracted items that duplicate the `<known>` list and each other). Proven (section 1):
"Uses Postgres." and "uses postgres" are one fact to the extractor and two to the journal, so a statement the extractor treats as new-but-same-as-itself is deduplicated
within one extraction but not against the stored one; a tombstone made from "uses postgres." does not suppress "uses postgres". `core/MemoryTags.ts:28 normalTag` and
`Classify.ts:25` (trim+lower) are different shapes, fine. Stop words: single list (`sessions/search/Terms.ts:10`); the fake embedder tokenises separately (`Fake.ts:134`), fine.
Home: `core/src/MemoryText.ts` exporting one `normalStatement` that both packages import (core is the lower layer). Decide: punctuation stripped or not (strip is the safer for "same fact", but changes tombstone hashes:
`MemoryTombstones.ts:35` hashes the normal form, so a change needs a re-hash/migration; keep the old form for hashing and add the new for comparison only).
Migration: 3 files + migration decision. Risk: medium-high (persisted hashes).

### C11. Mutex / deferred / sleep-until-abort / abort detection (H frequency, trivial code)
- Mutex "run one at a time" byte-identical x3: `agent/src/events/Emitter.ts:95 Turn`, `sessions/Journal.ts:151 AsyncLock`, `core/models/Catalogue.ts:579 Mutex`; variant `storage/orm/mikro/Unit.ts:73 exclusive` (semantically the same).
- `deferred()` x2: `agent/default/nodes/Operations.ts:803`, `core/generation/Call.ts:147` (Bun has `Promise.withResolvers`).
- Abortable sleep x3: `sessions/Journal.ts:174 sleepUntil` (removes its listener), `sessions/services/SessionFeed.ts:71 pause` (does NOT remove the abort listener when the timer wins: leaks one listener per call on a long-lived turn signal), `sessions/Wakeups.ts:55`; plus `core/Clock.ts:25`, `kernel/Live.ts:44`.
  Neither abortable sleep checks `signal.aborted` first, so a signal that is already aborted waits the full time.
- Abort detection x6 with 3 spellings: `Journal.ts:169`, `TurnRunner.ts:452`, `Agent.ts:1201` (`instanceof Error && name==="AbortError"`), `Around.ts:70` (`instanceof DOMException && ...`), `agent/tools/Mcp.ts:474` (also TimeoutError), `ollama/Binding.ts:288`.
- `error instanceof Error ? error.message : String(error)`: 48 inline sites; `describe()` local helpers in SessionJobs/SessionApprovals/Agent; one variant adds `|| error.name` (`Builtin.ts:331`) so an empty-message Error is "Error" there and "" elsewhere.
Home: `core/src/Async.ts`: `Mutex`, `sleep(seconds, signal?)`, `isAbort(error)`, `errorText(error)`. Migration: ~15 files. Risk: low; mechanical.

### C12. Session-service plumbing (M, per API call)
- "Drain `runTurn` into a TurnResult then yield the output" (message "the loop ended with the turn's result") x4: `SessionEdit.ts:54`, `SessionRegeneration.ts:71` (25-line clone), `SessionGeneration.ts:65`, `SessionTurns.ts:198`.
- `withUnit` x2 byte-identical: `SessionApprovals.ts:56`, `SessionJobs.ts:60`; `describe` x2 same files.
- Optimistic settings write (`expectedVersion` check + `carried` + `sessionConfigOverriddenBy`) x3: `SessionSettings.ts:136`, `SessionTypeSettings.ts:143`, `SessionTypeTenantSettings.ts:150` (jscpd: 10-14 line clones each, plus `typeOf` pasted in the two type files). Drift candidate: `requireHarness(env, runtime)` is called in `SessionTypeSettings.ts:169` but neither the tenant layer (`:177` only `requireGraphSettings`) nor the session layer; may be intentional (only the type sets `runtime`; `SessionSettings.ts:8` says a session has no field for it), worth confirming.
- `recordEmbeddingUsage` (`SessionEmbedding.ts:259`) and `recordJudgeUsage` (`SessionMemoryResolution.ts:191`): same wrapper over `recordUsage`, `randomUUID()` turn id each.
- Two `priceUsage`: `core/models/Pricing.ts:407` (pricing table) and `sessions/Usage.ts:156` (tenant prices, bigint-scaled): different jobs, same name; and "tokens used": `agent/records/Context.ts:136` honours `countCachedTokens` (input+output, or +cache) but the session `limits` always sum input+output only (`storage Turns.ts:145`): the same word, two meanings; confirm intent.
Home: `sessions/src/services/Support.ts` (`collectTurn(stream)`, `withUnit`, `checkedVersion(latest, expected)`, `recordSideUsage`). Migration: 9 files. Risk: low; strong BDD cover.

### C13. CLI binding helpers and naming (L-M)
`harnesses/src/bindings/ClaudeCode.ts:71`, `Codex.ts:64`, `Pi.ts:96`: `Row`, `isRow`, `rowOf`, `text` identical x3 (jscpd 13-line clones). `mcp__<server>__<tool>` naming (`cliTool` / `plain`): `ClaudeCode.ts:148,153`,
`Codex.ts:140,144,217,359` and `agent/tools/Serve.ts:76 toolName`; Pi's identity mapping is intentional. Two other near-clones inside harnesses: `ClaudeCode.ts:300` vs `Codex.ts:251` (16 lines), `Codex.ts:246` vs `Pi.ts:238` (19). Gateway codecs: `decodeChatRequest`/`decodeResponsesRequest`/Anthropic's try/catch wrapper, and the SSE `for (chunk of encoded.feed...)` loops (`Anthropic.ts:476`, `OpenAiChat.ts:281`, 17 lines each).
Home: `harnesses/src/bindings/Rows.ts` (`isRow`, `rowOf`, `text`) and `agent/harness/Naming.ts` (`mcpNaming(server): IAiCliNaming`, which Serve.ts should use). Migration: 5 files. Risk: low. Also `isRecord` x7 (`Pricing.ts:149`, `Overrides.ts:107`, `Codec.ts:87`, `SettingsLadder.ts:63`, `TurnCause.ts:63`, `Base.ts:36 isPlainObject`, `bedrock/Converse.ts:341 record`, `ollama/Chat.ts:60 record`): one `core/Guards.ts`.

### C14. Schemas redefined (L-M)
- `agent/records/Messages.ts:255 AiFactRecordSchema` vs `core/operations/Results.ts:58 AiFactSchema`: field-for-field identical (kind, text, fromMessages, tags with the same default); `sessions/Around.ts:152` re-parses one into the other field by field.
- `agent/events/Kinds.ts:236 EVENT_BASE` vs `sessions/Events.ts:45 SESSION_EVENT_BASE`: same ten fields, comment-only differences.
- `agent/skills/Skill.ts:21 AiSkillSchema` vs `core/Prompt.ts:73 AiPromptSchema`: same name/description/template/parameters.
- Checked and NOT duplicated: Caller (`AiCallerSchema` one source, imported by 5 places), `MemoryEmbeddingSchema` (one, `sessions/MemoryQuery.ts:244`), usage (one `AiUsageSchema`; `usageSum`/`usageTotal` once in `agent/records/Usage.ts`; harness `usageOf` x3 + codec `usageOf` x3 map different wire formats, intentional), `MemoryVisibilitySchema` (one), cosine (one, `sessions/search/Rank.ts:20`, re-exported by storage; `Fake.ts` normalisation is not cosine).
- Error classes: 33 `extends Error` types; the `SessionError` family has a documented status table (`sessions/Errors.ts:10`); no second error-to-HTTP map exists in the packages (only the gateway's `refuse`, harnesses). Four ad hoc timeout error classes belong to C4.
Home: take the core definition and `.extend`/re-export in agent/sessions. Migration: 6 files. Risk: low-medium (schema default/strictness changes are visible in persisted records).

### C15. Folder/plugin readers (L)
`plugin-skills/src/Directory.ts:24-40 parseSkillMarkdown` and `plugin-prompts/src/Format.ts:35-60 parsePromptFile` share the same `FRONTMATTER` regex and `Bun.YAML.parse`. They DIFFER: the prompt parser wraps a YAML error in `PromptRefused`
and rejects a non-mapping; the skill parser lets the raw YAML SyntaxError escape and silently turns a non-mapping into `{}`. A skill with broken front matter therefore throws from `loadSkillFolder` (whether the watcher
catches it was not traced), while the same mistake in a prompt is a reported refusal. Both already share `kernel`'s `watchFiles`, and the directory existence check (`existsSync && isDirectory`) appears in both plus `Config.ts:52`, `bedrock/Models.ts:118` also call `Bun.YAML.parse` with their own try/catch.
Home: `kernel/src/Frontmatter.ts`: `splitFrontmatter(text): { data: unknown; body: string } | null` throwing one typed error. Migration: 3 files. Risk: low. `plugin-models` is not a third copy (it delegates to core's `loadModelCatalogue`).
Also `agent/engine/Node.ts:154 snakeCase` vs `agent/prompts/Source.ts:22` (`op_` + camel-to-snake): same job, regex differs; a leading capital gives `ab_c` vs `op__ab_c`; latent (names are camelCase).

## 3. Textual clones worth knowing (jscpd, top of the list not already above)

- BDD gherkin: `features/live/models.feature` 62-97 vs 103-138 (36 lines), 20-53 vs 145-178 (34); `plugins/FullLoop/AgentLoop.feature:12-45` vs `SessionTrace.feature:9-42` (34); `BedrockClaude.feature:4-27` vs `BedrockCodex.feature:4-26` and `CliMcp.feature:4-21`; `fake/approval_escalation_process.feature` vs `live/approval_escalation.feature` (17+15+14). Gherkin is 5.4 % duplicated; backgrounds/scenario outlines would remove most.
- `tests/agent/Delegates.test.ts:245-277` vs `tests/sessions/SubAgentSupport.ts:45-77` (`SlowModel`, 33 lines): the sessions copy is exported; tests/agent should import it from one shared test-support module (the only difference is `export`).
- `tests/bdd/plugins/Harnesses/StubCodex.ts:9-22` vs `StubPi.ts:8-21`, `StubCliMcp.ts:60-69` vs `StubCliPrompt.ts:7-17`: argv parsing (`text`, `delay`, `tools`), `--version`, stdin drain, delay. Home: `StubCli.ts` already exists in that folder: put `parseStubArgs()` there.
- `tests/bdd/StorageJournalSteps.ts:47-63` = `StorageSearchEmbedSteps.ts:20-36` = `StorageSearchSteps.ts:39-56` (17 lines, world setup); `StorageLibsqlSteps.ts:97` vs `StoragePostgresSteps.ts:102`.

## 4. Test-side duplication

Step definitions (scan of all `.step("...")` in tests/bdd: 998 registrations, 939 distinct texts, **43 texts registered more than once**):
- `plugins/SearchE2E/SearchE2ESteps.ts` re-registers about 30 steps that live in `SearchTools/SearchToolsSteps.ts`, `SearchQuery/SearchQuerySteps.ts` and `SearchEmbed/SearchEmbedSteps.ts` (the call/result/failure assertions at E2E:502-547 vs Tools:219-256, the embedder steps at E2E:357-384 vs Embed:170-334, "the host embeds with ..." E2E:263 vs Query:351). Bodies are the same except for the world type; one drift: E2E's `outputOf` and Tools' inline version both return `""` for a failed call so "the result text contains X" fails in the same way, but E2E additionally has "has at least {int} items" and "is not null" which Tools lacks, so a feature moved between the two worlds fails as an undefined step.
- `the plugin {string} is {string}` (+ `... with an error mentioning ...`), `the {string} registry lists {string}` / `lists nothing` are registered 5 times each (EndToEnd, Harnesses, KernelFeatures, ModelsProviders, ToolsSkillsSeams) over five worlds with different lookups (`world.plugin(id)` vs `world.snapshot().plugins.find`).
- Same text, DIFFERENT assertion: `the answer is {string}` is exact equality in EndToEnd:284 and ModelsProviders:178, "no error" in Harnesses:142 (the argument is ignored) and substring-of-type in ModelGateway/GatewaySteps.ts:362; `the answer mentions` is substring in both. A reader of a feature cannot tell which "is" applies.
- Also repeated: `the origin session approves it` / `an approval for {string} waits ...` (EscalationSteps.ts:203,220 vs FullLoop/FullLoopSteps.ts:442,424), `a kernel booted from this plugins file:` / `the plugins file becomes:` (Harnesses vs KernelFeatures), the prompt steps (Prompts vs PromptsFixes/Side).
Home: a `tests/bdd/shared/` registry per concern (`PluginSteps`, `ToolCallSteps`, `EmbedderSteps`, `KernelRegistrySteps`) taking a small world interface and merged with the existing `StepRegistry.use()` (Gherkin.ts:43); `find()` already raises on ambiguity so a double registration in one registry would be caught, hence the copies live in separate registries. Migration: ~12 files, no product risk.

Fake model providers (4 independent scripted-model implementations, 3 behaviours for "script exhausted"):
- `tests/agent/EngineSupport.ts:62 ScriptedGenerator`: repeats the LAST reply.
- `tests/bdd/plugins/ModelGateway/GatewaySteps.ts:23 GatewayModel`: repeats the last reply.
- `packages/plugin-providers/src/Fake.ts:76 ScriptedBinding` (shipped product code): **cycles** by default, `cycle=false` repeats the last: opposite default to the two test doubles.
- `tests/core/ClientBind.test.ts:39 FakeBinding`: a fixed answer. `capabilities()` / `textSettings()` with `textInTextOut({contextTokens:200_000, outputTokens:8_000, cachePoints:true})` and `maxOutputTokens:4096` are pasted in ScriptedGenerator, GatewayModel (and the subclasses `SlowModel` x2, `Reasoner`, `Injecting`, `SlowGenerator`).
Home: the test doubles of `tests/agent/EngineSupport.ts` extracted to `tests/support/Models.ts`; or reuse `plugin-providers/Fake.ts ScriptedBinding` behind a real `AiClient` (what bdd already does elsewhere).
Stub CLIs: Codex/Pi/ClaudeCode/Mcp/Prompt stubs share the argv shape (see section 3).

## 5. Ranked summary

| # | Cluster | Divergence | Frequency | Proven | Files to migrate | Risk |
|---|---|---|---|---|---|---|
| C1 | Token estimates (Recall vs Tokens) | drift | every turn | yes (4x) | ~5 | med |
| C2 | Truncation + markers | drift | every tool result | yes (ill-formed string) | ~7 | med |
| C3 | Operation call assembly / precedence | drift (redaction, spread order) | every operation | by reading | ~6 | high |
| C6 | Provider error classes / stream retry | drift | every failed call | yes (overflow) | ~5 | low |
| C5 | newId vs newId, raw randomUUID | drift | every record | yes | ~25 | med |
| C10 | normalStatement vs normalised | drift | every fact | yes | ~3 + migration | med-high |
| C7 | Embedding give-up status | drift | admin / drain | by reading | 2 | low |
| C9 | Plain JSON copy (7 variants) | drift | per request | yes | ~9 | low-med |
| C4 | Timeout races (5) | drift (abort wiring) | every tool call | by reading | 5 | low-med |
| C11 | Mutex/sleep/abort/errorText | drift (listener leak) | high | by reading | ~15 | low |
| C12 | Session plumbing | low | per API call | n/a | 9 | low |
| C13 | CLI binding helpers | none | startup | n/a | 5 | low |
| C14 | Schema twins | low | startup | n/a | 6 | low-med |
| C8 | Visibility / kinds constants | none today | every search | n/a | 2 | low |
| C15 | Front matter readers | drift | startup | by reading | 3 | low |
| T1 | BDD steps (43 shared texts, 1 semantic clash) | n/a | tests | scan | ~12 | none |
| T2 | Scripted fake models, stub CLIs | drift ("exhausted") | tests | by reading | ~8 | none |

Recommended order: C1 + C2 + C6 first (small, proven, user-visible); then C3 and C7; C5/C10 need a persisted-data decision; C11/C13/C14/C12 are mechanical clean-ups; tests last.

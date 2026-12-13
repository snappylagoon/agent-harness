# Live check on Bedrock: embeddings, search, summaries, Claude Code and Codex

Run on 2026-12-01 against `main` at 523208c (branch `feature/bedrock-live`), AWS profile `apex-dev`, region eu-west-1
(`bedrock-eu`), on this machine (Windows 11). This completes `LIVE_SEARCH_CHECK.md`, whose Bedrock part could not run (expired
token). Everything below was run for real; outputs are trimmed to what matters. The defects the `live-fixes` branch is fixing
(chunk sizing, `keep_messages` parsing, prompt wording, harness model passing, relevance floor) were **not** re-diagnosed:
they show up here and are marked **known, fix in flight**.

Scripts and scenarios added (all new files):

| file | what |
|---|---|
| `examples/LiveBedrockEmbeddings.ts [titan2\|titanmm\|trunc\|cohere3\|cohere4\|cohere-batch]` | every embedding probe of section 1 |
| `examples/LiveBedrockSummaries.ts [model] [runs]` | a cut tool result (4,000+ chars) and the update path with a previous summary |
| `tests/bdd/plugins/SearchLiveBedrock/` (`BedrockClaude.feature`, `BedrockCodex.feature`, `SearchLiveBedrock.bdd.test.ts`, `SearchLiveBedrockSteps.ts`) | `@live` scenarios, skipped unless `LIVE=1` |

It is a sibling directory of `SearchLive/` on purpose: `runFeatures` loads every `.feature` below its directory, and the
steps of these scenarios are a registry of their own. Re-run: `LIVE=1 bun test tests/bdd/plugins/SearchLiveBedrock`
(`FILTER="codex"` for one). Existing scripts used unchanged: `examples/LiveEmbeddings.ts`, `LiveSearchStore.ts`, `LiveSummaries.ts`.

## Digest

1. Embeddings work on every Bedrock family through `client.embed`; the real limits differ from the catalogue in four places (section 1).
2. Search by meaning with Titan v2 and Cohere finds the right item every time with no shared word; absolute scores are model-specific
   (Titan 0.19 to 0.59, Cohere v3 0.39 to 0.69, nomic 0.53 to 0.76), so a relevance floor has to be per model.
3. Haiku 4.5 follows the summary prompts far better than the small local models (sections, verbatim rules, identifiers, budget).
4. **Sonnet 5.5 fails `summarize` outright in 3 of 7 calls** (`invalid_output: ran out of output tokens (669)`): new defect.
5. **Codex never calls our tools even on Haiku 4.5**: root cause found, the Responses codec drops Codex 0.161's `namespace` tool group: new defect.
6. Claude Code finds and reads an earlier session on Haiku 4.5 (its own Bedrock route) and on GLM 5.3 (our gateway), keyword and Titan semantic, never on the person's own login.

## What was not run

- **`us-east-1` / `bedrock-us`**: nothing needed it; every model used was reachable from eu-west-1 (`bedrock-eu`).
- **Titan multimodal's documented image limits** (5 MB and the like): no refusal was found at any size tried (up to 11.3 MB), so the real limit is unknown.
- **Cohere v4's 128,000-token window**: a tokens-per-minute throttle (`ThrottlingException: Too many tokens`) stopped the bisection after about 290,000 tokens of probes; only 16,201 tokens (prose) and 24,000 (CJK) in one input were confirmed to work.
- **`cohere.embed-english-v3`** through our client: the catalogue has no row (`unknown_model`); it works raw (batch of 96, section 1).
- **Claude Code over our gateway on `eu.amazon.nova-2-lite-v1:0`** (the example of `MODEL_GATEWAY.md`): `unknown_model`, the catalogue serves no such row. GLM 5.3 was used for the gateway runs.
- **Sonnet 5.5 on the cut-result check**: it failed before answering (defect 2); only Haiku has a result there.
- **Twelvelabs marengo**: skipped as asked.

## Cost and calls

Prices used (public Bedrock list prices as I know them; the catalogue carries none, and Sonnet 5.5 has no price I could verify, so I
assumed the Sonnet 4.x tier): Titan text v2 $0.02 per million input tokens; Titan multimodal text $0.80 per million, image $0.00006
each; Cohere v3 $0.10 per million; Cohere v4 $0.12 per million; Haiku 4.5 $1 in / $5 out per million (cache write 1.25x, read
0.1x); Sonnet 5.5 assumed $3 / $15; GLM 5.3 not priced (a few cents at most, 12 k tokens).

| what | calls | tokens | about USD |
|---|---|---|---|
| Titan v2 text (probes, 3 store runs share) | about 190 | 230 k in | 0.005 |
| Titan multimodal (text and 20 images) | about 130 | 8 k text in | 0.01 |
| Cohere multilingual v3 / v4 / raw batches | about 110 / 40 / 11 | 17 k / 290 k / 5 k | 0.04 |
| Haiku 4.5, `LiveSummaries` + `LiveBedrockSummaries` | 17 + 4 | 20.5 k in, 4.5 k out | 0.04 |
| Sonnet 5.5, same two scripts | 14 + 3 | 16.5 k in, 5.6 k out | 0.13 |
| Claude Code on Haiku 4.5 (3 runs of 3 calls) | 12 | about 12 k cache write + 100 in/run, 450 out/run | 0.06 |
| Claude Code on GLM 5.3 through the gateway (2 runs) | 6 | 12 k in, 0.7 k out | below 0.05 |
| Codex on Haiku 4.5 through the gateway (3 runs, 4 calls each) | 12 | 35 k in per run (only the last call reports) | 0.15 |
| **Total** | about 500 embedding + 70 chat | | **about 0.5** |

The person's own Claude login was **not** used (see 5): every CLI turn reported a Bedrock id.

## 1. Embeddings on Bedrock through `client.embed`

### Titan text v2 (`bedrock-eu:amazon.titan-embed-text-v2:0`)

| | result |
|---|---|
| resolve | window 8,192, text only |
| dimensions | 256, 512, 1024 accepted; 2048 refused by us: `unsupported_setting ... (one of [256, 512, 1024])`; default is 1024 |
| `normalize` | true: norm 1.000; false: norm 0.742 (a 3-token text) |
| `purpose` | refused: `unsupported_setting: does not support: purpose` (by design) |
| image | `unsupported_media: does not support: file:image` |
| latency | first call 1.3 s (connection), then 93 to 190 ms; 1024 dims 100 to 380 ms; a 6,251-token text 1.3 s |
| usage | `inputTokens` is Titan's own count (3 for a 5-word text) |
| empty string | `ValidationException: expected minLength: 1, actual: 0` (not caught by us) |

**The real input limit** (bisection on `a a a ...`, then on `w0 w1 ...`): the count is exact and the limit is on **tokens**,
8,192, refused above it, with the verbatim error:

```
8,190 repetitions of "a " = 8,192 tokens: ok.   8,191 repetitions: ValidationException: 400 Bad Request: Too many input tokens.
Max input tokens: 8192, request input token count: 8193
```

There is a second, independent limit on **characters**: 50,000 (50,000 `x` embed, 6,251 tokens; 50,001:
`ValidationException: Malformed input request: expected maxLength: 50000, actual: 50001`). Text with about one token per two
characters hits the token limit first (about 16,000 characters); text of long tokens hits the character limit first. The catalogue
knows only the 8,192 tokens.

**Does `chunkText` (window 8,192, budget 6,553 rough tokens, 20% margin) keep every chunk under the real limit?** Real tokens per chunk:

| text | chunks | real tokens of each chunk | verdict |
|---|---|---|---|
| prose (97 KB) | 4 | 4,214 / 4,214 / 4,214 / 3,674 | fits (51%) |
| JSON (103 KB) | 6 | 6,971 / 6,988 / 6,987 / 7,087 / 7,199 / 4,160 | fits, 88% at worst |
| code (60 KB) | 3 | 7,753 / 7,753 / 7,449 | fits, **95%**: almost no margin |
| CJK (39 KB) | 7 | 7,745 x5, 7,741, 336 | fits, 95% |
| hex string (317 KB, no boundary) | 13 | **every chunk refused**: `Too many input tokens` (26,212 characters each) | **fails** |

So on Titan v2 prose, JSON, code and CJK are safe (thin margin on code and CJK), and a run of ids or hashes is not.
(**Chunk sizing: known, fix in flight.**)

### Titan multimodal (`bedrock-eu:amazon.titan-embed-image-v1`)

- Catalogue: `input.maxTokens` 128, modality image added, no image limits (no `maxBytes`, no formats), `inputsPerCall` 64 (the binding sends 1 per call).
- Text 256/384/1024 dims all work (5 tokens, 135 ms); 512: `unsupported_setting ... (one of [256, 384, 1024])`.
- **A real PNG image works at every size tried**: 8x8 (162 bytes), 64x64, 256x256, 1024x1024, 4000x30, 1600x1600 noise (2.05 MB), 2048x2048, and even 3000x3000 noise
  (**11.3 MB: accepted, 4.4 s**). Vectors of 256/384/1024. `[text, image]` in one call: two vectors (5 tokens: the image counts **0**).
- **The text limit of 128 tokens is not a refusal, it is a silent cut.** 699 repetitions of `a ` (about 350 tokens) were accepted,
  with `usage.inputTokens` of 100. Two texts that share their first 90 words and differ after have cosine **1.000000** (40 shared
  words: 0.688): everything after about 128 tokens is ignored, with no error and a usage figure that does not grow.
- **Does our gate agree with reality?** Text: yes, `chunkText` cuts to 102 rough tokens and the real count was 56 (prose) to 100
  (JSON, code, CJK, hex), never refused. Images: `embeddingInputsOf` lets through the 11.3 MB and the 8x8 PNG alike (no limits
  are declared) and Bedrock accepted both, so the gate and reality agree, but only because neither has a limit that was found.
  The image's `usage` is 0, so image cost cannot be counted from usage.

### Cohere v3 (`cohere.embed-multilingual-v3`) and v4 (`cohere.embed-v4:0`)

| | v3 multilingual | v4 |
|---|---|---|
| default / allowed dimensions | 1024 / 1024 only (256: `unsupported_setting`) | 1536 / 256, 512, 1024, 1536 (all four work); 2048 refused by us |
| `purpose` document, query, classification, clustering | all four accepted (`input_type` search_document, search_query, ...) | all four accepted |
| `normalize` | refused: `does not support: normalize` | same |
| latency | 130 to 170 ms warm, first 970 ms | 150 to 200 ms warm, first 1.0 s |
| window (catalogue) / real | 512 tokens; **also 2,048 characters per text**: `expected maxLength: 2048, actual: 4920` | 128,000 tokens (not confirmed above 24,000) |
| `truncate: NONE` | over 512 tokens: `ValidationException: Invalid parameter combination` (the largest ok was 508 tokens of `a `: exact) | not reached |
| batch | **client refuses 65 to 96 inputs**: `unsupported_setting: inputs=96 (at most 64)`; 64 works (286 tokens) | same (438 tokens) |

- **The real batch limit is 96, the catalogue gate says 64.** Raw `InvokeModel` (multilingual v3, english v3, v4 through `eu.`):
  64 and 96 texts: 96 vectors back; 97: `ValidationException: Invalid parameter combination`. The binding's own `perCall: 96` is
  therefore right and unreachable: `EMBED_BATCH = 64` in `Describe.ts` is what the client enforces first. (Low: a drain of
  64 per call is only a third slower than 96, but the two numbers disagree.)
- **Cohere v3 chunks, window 512, budget 409 rough tokens**: prose 322 real tokens per chunk (fits), CJK 173 to 177 (fits), **code
  504 of 512 (98%, one more line breaks it)**, **JSON and hex: every chunk refused** (`Invalid parameter combination`: the message
  never says it is the token limit, which is why this reads like a different problem). Chunk sizing: **known, fix in flight**.
- Cohere v4 chunks (window 128,000 so one chunk): prose 16,201 tokens ok, CJK 24,000 ok; JSON 103 KB, code 60 KB, hex 317 KB:
  `ThrottlingException: Too many tokens, please wait before trying again.` after about 290,000 tokens in 4 minutes: a quota of the account, not the model's window. A
  `ThrottlingException` is a quota the client may retry; whether our client retries it was not checked here.
- **`cohere.embed-english-v3`**: `unknown_model: provider 'bedrock-eu' serves no model 'cohere.embed-english-v3'` (not in the catalogue's table; the account lists it, raw calls work).

**Cohere v4 images.** Our binding is text-only (`cohereBody` sends `texts`; the capability says `text`). In reality v4 takes
images: a raw `InvokeModel` on `eu.cohere.embed-v4:0` with
`{"input_type":"image","embedding_types":["float"],"images":["data:image/png;base64,..."],"output_dimension":256}` answered
`response_type: embeddings_by_type`, 256 dimensions, HTTP 200 (the same call on the bare id `cohere.embed-v4:0` was answered
by the throttle at that moment, so it is not conclusive). To support it: add `Image` to the family's modalities and to the
catalogue row (with the image limits Cohere documents: a maximum size and formats), have `inputsOf` pass images through for
this family, build the body with `input_type: "image"` and `images` (one image per call, a text batch stays `texts`), and read the same
`embeddings.float`. Mixed text and image in one input needs Cohere's `inputs` form, which is a further step.

## 2. Drain and search on a real store

`bun examples/LiveSearchStore.ts <model> [dimensions]`: 3 sessions, 5 turns, 10 edges, 3 turn summaries, 3 facts. All three
models drained 16 owners in 3 calls, 0 failed, 0 given up.

| | Titan v2 (512) | Cohere multilingual v3 | Cohere v4 (512) | nomic (first report) |
|---|---|---|---|---|
| drain | 3.1 s (calls 1.2 s for 3, 1.5 s for 10, 0.36 s for 3) | 1.7 s (1.1 s, 0.34 s, 0.17 s) | 1.5 s | 11.8 s (cold load) |
| "canine making noise at the postal worker", best / 2nd / 3rd | 0.593 summary, 0.544 edge, 0.198 | 0.691, 0.641, 0.470 | 0.514, 0.510, 0.269 | 0.760, 0.753, 0.498 |
| "database ran out of connections under load" | 0.399 edge "Postgres pool is exhausted", 0.347 summary, 0.172 | 0.526, 0.519, 0.444 | 0.481, 0.469, 0.370 | 0.579, 0.578, 0.472 |
| "migrating off container orchestration to save money" | 0.397 summary "moving ... off Kubernetes", 0.325, 0.266 | 0.593, 0.562, 0.539 | 0.578, 0.565, 0.432 | 0.625, 0.592, 0.534 |
| `memory_search` "how does the client settle what it owes" | 0.186 (wire transfer fact), then 0.020, 0.012 | 0.387, 0.214, 0.160 | 0.223, 0.047, -0.040 | 0.532, 0.390, 0.354 |
| "dietary restrictions and medical sensitivities" | 0.376 (vegetarian fact), 0.078, 0.000 | 0.434, 0.225, 0.196 | 0.324, 0.084, 0.076 | 0.610, 0.401, 0.321 |
| "no electric punishment devices for animals" | 0.189 (shock collars fact), 0.067, 0.055 | 0.430, 0.298, 0.165 | 0.374, 0.074, 0.065 | 0.547, 0.400, 0.357 |

- Semantic and hybrid found the right item first in 18 of 18 queries with no shared word; keyword mode found nothing for the
  paraphrases (and matched `the` again, 0.167, as the first report saw).
- **Titan scores are low in absolute terms** (the correct fact at 0.186, 0.189) against nomic's 0.53 and Cohere's 0.39 to 0.43:
  the ranking is as good, the numbers are not comparable. A single relevance floor (the first report suggested one against the 0.32 to
  0.40 noise of nomic) would drop correct Titan hits; the floor has to be per model, or relative to the best hit (the gap between the
  right fact and the next is 0.12 to 0.17 on Titan, 0.17 to 0.22 on Cohere v3). **Known, fix in flight (relevance floor)**; this is the evidence for it.
- Titan returns slightly negative similarities for unrelated facts (`rel=0.000 sim=-0.001`, `sim=-0.040` on v4): `rel` is clamped at 0.

## 3. Summary prompts on Claude

`LiveSummaries.ts` on the same 3 conversations (and the split coding session for the update path), Haiku 4.5 then Sonnet 5.5.
Two things the script does not exercise are in `LiveBedrockSummaries.ts` (its coding log is 1,790 characters, under the 2,000
character cut, so the marker `…[N more characters not shown]` is **never** shown to the model there; the first report's "2,500+
characters" no longer holds for the script on `main`).

### Haiku 4.5 (`eu.anthropic.claude-haiku-4-5-20251001-v1:0`)

| conversation | calls | sections | quotes verbatim | identifiers | keep_messages | tokens / target | overBudget |
|---|---|---|---|---|---|---|---|
| short chat | 2 | none (a paragraph) | "no oven": reworded (a constraint kept, not the words) | 3 of 3 | `["a3"]` | 108 / 273 | no |
| coding session | 2 | Goal, Instructions and preferences, Progress, Facts and identifiers, Next | "Do not touch anything under src/billing." copied | 5 of 5 | `["b10"]` | 290 / 275 | no |
| constraints and correction | 2 | six (Goal ... Next) | `"Never use the word "synergy""` copied; "under 120 words (corrected from 200)" | 4 of 4 | `["c7"]` | 255 / 284 | no |
| coding, first half | 2 | five | copied | 4 of 5 (`sid` missing: not yet said) | `["b1"]` | 264 / 264 | no |
| coding, second half + previous | 1 | Goal, Progress, Decisions, Facts (no Instructions, no Next) | billing rule carried into Goal | 5 of 5 | `["b10"]` | 263 / 275 | no |

- **Sections**: 4 of 5 (the 4-message chat is a paragraph). **Quotes**: constraints and corrections copied verbatim, the "no oven" one
  reworded. **Identifiers** kept. **overBudget** 0 of 5 summaries and 0 of 4 turn summaries (turn summaries 51/60, 178/161, 83/60, 73/60 tokens:
  three above their target, all inside the tolerance). **JSON** valid in 17 of 17 calls (wrapped in a ```` ```json ```` fence every time,
  parsed correctly). The coding session's correction ("print the session id, field `sid`") is in the summary. The 4-message chat's
  target (273) is again larger than its source (157), as in the first report (**prompt wording: known, fix in flight**).
- **`keep_messages` (known, fix in flight)**: in 4 of 5 first calls Haiku wrote the bracket form of the transcript, `["[a3]"]`,
  `["[b1]"]`; each triggered the repair call (**calls = 2**, the cost of every summary doubled), and the repair returned
  **`[]`** (or only the latest message), so the constraint (`c1`) and correction (`c5`) messages were **never kept** (`mustKeepOk`
  false in 4 of 5), exactly the failure of the small models. A capable model does not escape it.
- **Cut result** (`LiveBedrockSummaries.ts`, log of 4,000+ characters, the counts "2 failed, 118 passed, 120 total. Exit code 1." past the cut; the user's last message asks about
  the state of the whole run): the model did **not** guess the counts (`guessedCounts: false`), kept the src/billing rule and the exact
  file and line, and said in `left_out` "The tool output for test run was truncated; most unit tests passed" (so it noted the cut, but
  not in the summary, and "most unit tests passed" is read from the visible PASS lines). It wrote "Blocked." and its Next does not
  name the user's open question about the whole run. 2 calls (bracket ids again).
- **Update path** (previous summary with two rules and a budget; new messages change a limit from 200 to 120 words, add a risk and rename the project): Haiku kept "Always answer in Portuguese.", replaced the limit
  (`"Keep it under 120 words."`), kept 1.2M, owner Marta, added the risk and the new name, and moved "Send the draft to Marta" to "Send ... to the board"
  (an inference not in the conversation: a small invention). Sonnet kept "Send the revised draft to Marta, as planned" and said the user has not confirmed it.
  Both carried the old rule and applied the correction.

### Sonnet 5.5 (`eu.anthropic.claude-sonnet-5-5`, one comparison run)

- **`summarize` failed with `invalid_output` in 3 of 7 summarize calls** (coding session, coding first half, and the 4,000-character cut case of `LiveBedrockSummaries.ts`; the four others passed):
  `the model ran out of output tokens (669) before it finished: give a larger maxOutputTokens (thinking counts against it)`;
  the stop reason was `max_tokens` after 1 call, no repair and no tighten. `outputTokensFor(target)` gave 669 to 676 tokens for a
  target of 275 to 280; Sonnet wrote a longer, more thorough summary (a complete `Progress` with the test counts, `Facts`, `Open
  questions`) that the cap cut in the middle of the JSON. When it fit it was over the target (340 tokens for a target of 284 on the
  constraints conversation; Haiku: 255). So the cap protects the budget by failing the whole compaction.
  **New defect, high**: a more capable model is the one that breaks. Fix: on `max_tokens`, retry once with an instruction to be shorter
  (the tighten pass the code already has for `overBudget`), or give the cap headroom, and never return `invalid_output` for a stop reason the operation can recover from.
- Where it passed: all sections (seven on the short chat), 1 call each, correct `keep_messages` without brackets (`["a3"]`, `["c5"]`, `["b10"]`:
  the correction `c5` kept, `c1` not), constraints quoted. One flaw: the rule is rendered with **JSON escapes left in the text**,
  `"Never use the word \"synergy\"."`, so a literal-match check on the rule fails (quotes `[false, true]`).
- Turn summaries (4 of 4 fine): 72/60, 217/161, 89/60, 66/60 tokens, 1.2 to 3.7 s; the second constraints turn needed 2 calls.

### Against the first report's small models

qwen3.5:4b and 9b: 0 of 9 with sections, rules paraphrased (0 of 3), `keep_messages` absent or wrong, 9b hard failure on the coding session.
Haiku 4.5: sections 4 of 5, rules verbatim (3 of 4), identifiers kept, no hard failure; but the same `keep_messages` bracket problem, so the
prompts work on a capable model and the remaining problems are the parser (known, in flight) and the Sonnet output cap (new).

## 4. Other operations (one call each, the email conversation)

| op | Haiku 4.5 | Sonnet 5.5 |
|---|---|---|
| title | "Atlas Migration Status Email" (0.68 s, 554 in / 16 out) | "Atlas Migration Status Email for CFO" (0.65 s, 726 / 24) |
| fact extraction | 3 items, ids valid, tags lowercase dotted (`atlas.migration`): a decision "email under 120 words, to the CFO only, no technical details", the budget, the vendor risk. **Missed the durable preference** ("never use the word synergy", "Portuguese") (1.35 s, 619 / 218) | 5 items including the preference "Never use the word synergy ..." from c1, the decision, budget, risk (5.0 s, 821 / 722) |
| memory recall | `["f1"]` correct (0.65 s, 262 / 16) | `["f1"]` (0.59 s, 358 / 13) |
| memory resolve | `same: [f1]` correct (0.67 s, 341 / 25) | `same: [f1]` (0.65 s, 463 / 26) |

JSON valid throughout; Haiku, like the small models, keeps the transient instruction and skips the standing rule.

## 5. The real CLIs on Bedrock

Scenarios: `tests/bdd/plugins/SearchLiveBedrock/*.feature`. Setup as in the first report (a scripted model writes session `s1`; `s2`
runs on the real CLI with only the four search tools allowed over MCP); the embedding is `none` or Titan v2 (`bedrock-eu:amazon.titan-embed-text-v2:0`).
The drain before the semantic run: 2 claimed, 2 embedded, 1 call.

### Claude Code 2.1.331: PASSED, four scenarios of four (five runs)

| model (route) | embedding | calls, in order | time | tokens |
|---|---|---|---|---|
| Haiku 4.5 (Claude Code's own Bedrock route) | none | `session_search {"query":"conveyor","mode":"keyword","limit":5}` then `session_read {"session_id":"<s1>","scopes":["turn_edges"],"from_position":1,"to_position":1}`; answer "The tool you deploy with is **Azure Conveyor**" | 6.8 s | 3 calls: 10 in + 11,369 cache write, 5 in + 11,369 cache read, ...; 161 / 156 / ~12 out |
| Haiku 4.5 | Titan v2 | `session_search {"mode":"semantic","query":"publish software to customers tool","limit":5}` then `session_read {"scopes":["turn_full"],"from_position":1,"to_position":1}`; "The tool is **Azure Conveyor**" | 8.1 s (with the drain) | 179 out, 11,390 cache write, ... |
| GLM 5.3 (**our gateway**) | none | `session_search {"mode":"keyword","query":"conveyor"}`, `session_read {"scopes":["turn_full"]}` | 6.2 s | 2 in + 5,806 cache write, 61 out, ... |
| GLM 5.3 (our gateway) | Titan v2 | `session_search {"mode":"semantic","query":"when do we publish software to customers and which tool"}`, `session_read {"scopes":["turn_full"],"turn_ids":[...]}`; "Publishing happens every Thursday ... via the **Azure Conveyor**" | 5.2 s | 83 + 160 out |

- **The tool names the CLI shows** are `mcp__atlas__session_search` and so on (`ClaudeCode.ts`); the events record the plain names
  `session_search`, `session_read` (`toolu_bdrk_...` ids on Haiku: the Bedrock Anthropic ids; `call_...` on GLM, the gateway's).
- **Not the person's own login**: every `model.generated` address of the CLI turns was `anthropic.claude-haiku-4-5-20251001-v1:0` (Haiku) or
  `global.zai.glm-5.3` (GLM), never `claude-sonnet-5-5` (what the person's login answered as in the first report); the response ids are `msg_bdrk_...`. The step
  "no model call of the turn was served by the person's own Claude login" asserts it.
- **Which route**: Haiku 4.5 is an Anthropic model on Bedrock, so Claude Code uses its own Bedrock route (`CLAUDE_CODE_USE_BEDROCK`, `ClaudeCode.ts` `route()`); our gateway is
  on the path only for a non-Anthropic Bedrock model, which is why GLM 5.3 was added to prove the gateway on Bedrock.
- **First call size**: about 11,400 tokens (Haiku route) or 5,800 (GLM): the CLI's own prompt and tool schemas, written to the cache once.
- **Embedding on Titan changed nothing for the model**: it asked in `semantic` mode with a paraphrase and the hit was the earlier
  session. In the keyword run of the existing `CliMcp.feature` scenario on Haiku (query `rollout`) the first hit was the **current** session's own prompt
  ("In an earlier session we talked about a rollout...", session `747e42c0`, first hit) before the real one: `session_search` returns
  the session in progress too (low; the model recovered by reading another session).

### Codex 0.161.0 on Haiku 4.5 through the gateway: **FAILS**, root cause found (new defect, high)

Three runs, always the same: the model (capable, no tool-calling problem elsewhere) never called `session_search`. Calls made:
`mcp__codex__list_mcp_resources` (`{"resources":[]}`), `mcp__codex__list_mcp_resource_templates` (`{"resourceTemplates":[]}`), and once
`mcp__session_search__read_mcp_resource {"server":"session_search","uri":"semantic?query=when+do+we+publish..."}`
(the model took the tool's name for an MCP server). Final answer: "I don't see the MCP session_search tool available in this environment.
The MCP resources and templates lists are empty ...". 9.2 s; the last call 35,257 in / 341 out; **the first three calls report 0 tokens** (known).

**Why**: with `MODEL_GATEWAY_DEBUG=1` and a temporary log line (reverted, not committed) the gateway saw `tools=10`, and the raw request holds:

```
function: exec_command, write_stdin, list_mcp_resources, list_mcp_resource_templates, read_mcp_resource, request_user_input,
          view_image, get_goal, create_goal, update_goal
namespace "multi_agent_v1" (5 tools: close_agent, resume_agent, send_input, spawn_agent, wait_agent)
namespace "mcp__atlas"     (5 tools: ask_user_question, memory_read, memory_search, session_read, session_search)
```

Codex 0.161 sends its MCP tools **grouped in a `namespace` tool**, and `OpenAiResponses.ts` takes only `function` tools ("`namespace`,
`web_search`, `custom` and the rest are left out", documented in the codec). So our four tools never reach the model; the
10 tools it sees are Codex's own. The first report's Ollama failure was not (only) a small model's weakness. Fix: flatten a namespace
into function tools named `<namespace>__<name>` (or the form Codex expects back; its `function_call` items then carry the namespace),
and keep the mapping for the call coming back. The gated scenario `BedrockCodex.feature` asserts the call and fails until that is done.

## 6. Timing and cost per operation (the numbers to set)

Latency is warm, from eu-west-1; tokens are the model's own; USD at the prices above.

| operation | latency | tokens | USD |
|---|---|---|---|
| Titan v2 embed, one short text | 93 to 190 ms (1.3 s first call) | 3 to 10 in | 0.0000002 |
| Titan v2 embed, a 6,251-token text | 1.3 s | 6.3 k | 0.00013 |
| Titan v2 batch of 8 or 10 (sequential, one input per call) | 1.3 s / 1.5 s (about 150 ms each) | 48 / about 100 | below 0.000005 |
| Titan multimodal: text / image (any size) | 135 ms / 135 to 580 ms (4.4 s for 11 MB) | 5 / 0 (usage not reported) | 0.000004 / 0.00006 |
| Cohere v3 or v4, batch of 3 / 10 (a batch of 64 was not timed) | 165 to 195 ms / 270 to 340 ms | 286 for 64 (v3), 438 (v4) | 0.00003 / 0.00005 for 64 |
| drain of 16 owners (3 calls) | Titan 3.1 s, Cohere v3 1.7 s, Cohere v4 1.5 s | about 200 | negligible |
| Haiku `summarize` (target about 275) | 1.9 to 4.2 s, **1 call when keep_messages is fine, 2 today** | 650 to 2,150 in, 160 to 360 out per call | 0.004 per call, 0.007 with the repair |
| Haiku `turnSummary` | 0.85 to 1.6 s | 310 to 1,296 in, 58 to 164 out | 0.0013 |
| Haiku title / fact extraction / recall / resolve | 0.68 / 1.35 / 0.65 / 0.67 s | 554 / 619 / 262 / 341 in; 16 / 218 / 16 / 25 out | 0.0006 / 0.0017 / 0.0003 / 0.0005 |
| Sonnet 5.5 `summarize` (assumed prices) | 4.2 to 5.4 s | 920 to 2,300 in, 520 to 680 out | 0.011 to 0.017 per call; fails 3 of 7 |
| Sonnet 5.5 `turnSummary` / title / extraction | 1.2 to 3.7 s / 0.65 s / 5.0 s | 418 to 1,705 in, 104 to 306 out | 0.004 / 0.001 / 0.012 |
| Claude Code search turn on Haiku 4.5 (3 model calls) | 6.8 to 8.1 s | about 11.4 k cache write once, then cache reads | about 0.015 |
| Claude Code on GLM 5.3 through the gateway | 5.2 to 6.2 s | 5.8 k cache write | not priced |
| Codex turn on Haiku 4.5 (fails) | 9 s | 35 k in | about 0.04 |

Values to set from this:

- **Titan drain batch**: the family takes one input per call, so a batch of N is N sequential calls at about 150 ms: 32 inputs is
  about 5 s, 16 about 2.5 s; keep 16 to 32 and run it off the turn path. Cohere takes up to **96** per call at 0.3 s for ten: 64 (what the client allows) is one call, so set `inputsPerCall`
  to 96 if a larger drain is wanted. Embedding cost is negligible (a million edge tokens is 2 cents on Titan).
- **Summary budgets**: Haiku honours the target (0.95 to 1.05x), so the ceiling `target + 256` is safe for it; Sonnet writes 2x the target and needs either headroom (about 1,000 output tokens for a 275 target) or a retry on `max_tokens`. At about 0.004 to 0.007 per Haiku summary, even a
  compaction every 20 turns is a rounding error; the `keep_messages` repair doubling the call is the only avoidable cost.
- **Titan multimodal text** must be treated as a 128-token window that **silently cuts**: cut to 102 rough tokens as now, never longer.

## Defects, ranked

New unless marked.

1. **High, new: Codex receives none of our MCP tools** (the Responses codec drops the `namespace` group Codex 0.161 uses; evidence in 5). Our own `mcp__atlas` namespace and `multi_agent_v1` were both dropped, so the model sees 10 built-in tools only.
2. **High, new: `summarize` returns `invalid_output` when the model fills its output cap** (Sonnet 5.5, 3 of 7 calls: `ran out of output tokens (669)`), with no tighten/retry; the cap is `outputTokensFor(target)` = about 2.4x the target.
3. **High, known, fix in flight: `keep_messages` bracket form** (`["[a3]"]`): Haiku does it in 4 of 5 first calls, so every compaction costs 2 calls and the repair empties the list (constraint and correction messages not kept, 4 of 5).
4. **Medium, known, fix in flight: dense text overflows** Titan v2 (hex: every chunk refused; code and CJK chunks at 95% of 8,192) and Cohere v3 (JSON, hex: every chunk refused; code 98%); the error text for Cohere is `Invalid parameter combination`, which does not name the cause. Also a 50,000 character limit on Titan v2 and a 2,048 character one per text on Cohere v3 that the catalogue does not know.
5. **Medium, new: Titan multimodal truncates text beyond 128 tokens silently** (cosine 1.000 for texts equal in their first 90 words, usage capped at 100).
6. **Medium, new: catalogue vs reality** for Cohere: `inputsPerCall` 64 but 96 is real (the client refuses 65 to 96 inputs); `cohere.embed-english-v3` has no row (`unknown_model`); Titan multimodal image `usage` is 0; Cohere v4 images possible but not bound (section 1).
7. **Medium, known, fix in flight: absolute scores differ by model** (Titan 0.19 for the right fact), so a relevance floor must be per model.
8. **Low, new: Sonnet's summary text carries JSON-escaped quotes** (`\"synergy\"`); **Haiku invents "Send to the board"** in the update path; the second-half summary dropped the "Instructions" and "Next" sections.
9. **Low, new: `session_search` returns the session in progress** (its own prompt was the first hit of a keyword search).
10. **Low, new: `LiveSummaries.ts` never exercises the cut** (its tool log is 1,790 characters, under 2,000); `LiveBedrockSummaries.ts` does.
11. **Low, new: Node warning `MaxListenersExceededWarning ... 11 timeout listeners added to [ClientHttp2Session]`** after about 60 sequential Bedrock embed calls (a listener per call on a reused HTTP/2 session).
12. **Low, new: the example model of `MODEL_GATEWAY.md` (`eu.amazon.nova-2-lite-v1:0`) is not served** (`unknown_model`) without a catalogue row; empty text to Titan is refused by Bedrock (`minLength: 1`) and not caught earlier; Codex reports 0 tokens for 3 of 4 calls (known).

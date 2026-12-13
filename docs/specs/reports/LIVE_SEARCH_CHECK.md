# Live check of memory, session search, embeddings and summaries

Run on 2026-12-01 against `main` at e1fb76d (branch `feature/search-live`). Everything here was run for real, on this machine
(Windows 11), with Ollama (`qwen3.5:4b`, `qwen3.5:9b`, `nomic-embed-text`, `qwen3-embedding`) and the real `claude` CLI.

## What could not be run, and why

- **Every Bedrock check** (Titan v2 text, Titan multimodal, Cohere, Haiku-class summaries, Claude Code on a Bedrock model): the
  `apex-dev` SSO token is expired (`aws sts get-caller-identity`: "Token has expired and refresh failed"; our client:
  `CredentialsProviderError: Token is expired`). `aws sso login` needs a browser and a person, so it was not attempted. A Bedrock
  Claude run of the CLI scenarios fails cleanly (`cause=model_unavailable`, 3 s), so it is a credential error, not a defect. The scripts
  and scenarios take the model as an argument: `AWS_PROFILE=apex-dev bun examples/LiveEmbeddings.ts bedrock-eu:amazon.titan-embed-text-v2:0 --dimensions 512`,
  `bun examples/LiveSummaries.ts bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0 out.json`, and
  `bun examples/LiveSearchCli.ts bedrock` re-run everything once logged in.
- **Codex calling one of our MCP tools**: Codex ran against the gateway on Ollama but its model never called a search tool (see 4).
- **Titan v2's real 8,192-token limit**, image input on Titan multimodal, Cohere `purpose`: not run (Bedrock). Image refusal and the
  window logic were verified on two Ollama models.

## What was installed

`ollama pull nomic-embed-text` (274 MB, 768 dimensions, 2,048-token window). Already present: `qwen3-embedding:latest` (4096
dimensions, 16,384-token window as our catalogue discovers it), `qwen3.5:4b`, `qwen3.5:9b`.

## Cost and calls

- Bedrock: **0 calls**. Ollama: local, free.
- Embedding calls: about 60 (probes, 2 store runs of 3 calls each, 5 CLI turns).
- Summary operations: 2 models x 14 calls = 28 model calls, plus 2 models x 4 sanity calls (included in the 14).
- Claude Code CLI turns: 8 runs. The **first 3 ran on the person's own Claude login** (answered as `claude-sonnet-5-5`, about 9,000
  cached input tokens and 100 to 200 output tokens per call, 3 calls per turn), because of defect 1 below, not on the model the scenario
  named. That is a few cents of the person's own account. After the fix to the scenario every claude turn ran on Ollama `qwen3.5:4b`.
- Codex: 3 turns of 300 s on Ollama (no cost).

## 1. Embeddings (through `client.embed`)

Script: `examples/LiveEmbeddings.ts <provider:model>`.

| | `ollama:qwen3-embedding` | `ollama:nomic-embed-text` |
|---|---|---|
| default dimensions | 4096 | 768 |
| `dimensions` | 256, 512, 1024, 2048 accepted | 256, 512 accepted; 768 is the model's own; 1024 and 2048 refused: `unsupported_setting ... (one of [256, 512, 768])` |
| unit vectors | norm 1.0000 (every size) | norm 1.0000 |
| `purpose` (document, query, classification) | refused: `unsupported_setting: does not support: purpose` | same |
| `normalize` | refused: `does not support: normalize` | same |
| image input | `unsupported_media: does not support: file:image` (4 byte PNG) | same |
| usage | `inputTokens` present (3 for a 5-word text, 6 for a batch of 3), `outputTokens` 0 | same |
| first call (model load) | 18.6 s | 28.8 s |
| warm single / batch of 3 / batch of 10 | 100 to 160 ms / 320 ms / 3.5 s | 60 ms / 1.0 s / 2.7 s |

Purpose handling per family: both Ollama families refuse `purpose` loudly (by design: only Cohere takes one, Titan refuses it, see
`Embeddings.ts`); the host's `embeddingSettings` sends `purpose` only when `capabilities.input.purposes` is true, so this is not a
defect. Not run: Titan, Cohere.

### Chunking against the real window (usage is the model's own token count)

Window 16,384 (qwen3-embedding) and 2,048 (nomic); `chunkText` budget = window x 0.8; English text made of one repeated sentence.

| text (rough tokens) | whole text | chunks (real tokens each) |
|---|---|---|
| 0.5 x window | fits (6,355 real for 8,196 rough) | 1 chunk, 6,355 |
| 0.95 x window | fits, 12,151 real for 15,567 rough | 2 chunks, 10,007 + 2,192 |
| 1.1 x window | fits, 14,083 real for 18,024 rough | 2 chunks, 10,007 + 4,124 |
| 1.6 x window | `context_overflow: the input length exceeds the context length` | 3 chunks, 10,007 + 10,030 + 582 |
| nomic, 1.6 x window | `context_overflow` | 3 chunks, 1,231 + 1,234 + 115 |

- Overlap: 226 to 228 characters (one or two sentences) between neighbours, as designed. Total real tokens embedded is about 4%
  above the text's (20,619 for a text of 19,6xx).
- For ordinary English the rough counter **over**counts by about 1.3x, so chunks fill only 61% to 76% of the real window: safe, but
  about a quarter more calls than needed.
- **Defect (high): for dense text the rough counter undercounts and the chunks overflow the real window.** nomic, window 2,048,
  budget 1,638 rough tokens (the same 20% margin):

  | text | chunks | real tokens per chunk |
  |---|---|---|
  | CJK (13,200 chars) | 9 | 1,640 every chunk (fits: about 1 token per character) |
  | JSON array (27 KB) | 6 | **every chunk `context_overflow`** |
  | code lines (15 KB) | 4 | first three `context_overflow`, the last (131 tokens) fits |
  | hex string (95 KB, no boundary) | 15 hard splits | **every chunk `context_overflow`** |

  A message that holds a pasted log, JSON or code therefore never gets a vector: each chunk fails, the owner is retried 3 times and
  given up (`drainEmbeddings` reports `givenUp`). The 20% margin is not enough for non-prose text. Proposed: count with a conservative
  per-character floor as well (for example `max(rough, ceil(chars / 2.5))` for text with few spaces), or make the margin a per-model
  option and retry an overflowing chunk by halving it instead of giving up.

### Drain on a real store and search by meaning

Script: `examples/LiveSearchStore.ts <provider:model> [dimensions]`: a libSQL file in a temp folder with 3 sessions, 5 turns (10 edges),
3 turn summaries and 3 facts, then `drainEmbeddings`, then `searchSessionHistory` and `searchSessionMemory` with queries that share
no word with the target.

| | nomic-embed-text | qwen3-embedding at 512 dimensions |
|---|---|---|
| drain | 16 claimed, 16 embedded, 16 vectors, 3 calls (3 facts, 10 edges, 3 summaries), 11.8 s including the cold load | same counts, 3 calls, 6.4 s (calls 1.2 s, 3.5 s, 1.4 s) |
| failed / given up | 0 / 0 | 0 / 0 |

`session_search`, "a canine making noise at the postal worker" (the text says "dog barks at the mailman"; no shared word, keyword mode:
0 hits):

| mode | nomic | qwen3-embedding (512) |
|---|---|---|
| semantic | 0.760 edge/first "My dog keeps barking at the mailman...", 0.753 summary "The user's dog barks at the mailman...", 0.498 edge/last | 0.727, 0.680, 0.456 |
| hybrid | the same three, same scores | |

"the database ran out of connections under load" -> nomic: 0.579 "Our Postgres pool is exhausted...", 0.578 summary, 0.472 a
Kubernetes summary (a weaker hit; hybrid ordered 0.578, 0.471, 0.579: the order is RRF rank, the number is the absolute relevance, so
they need not agree). qwen3-embedding: 0.797, 0.771, 0.571. "migrating off container orchestration to save money" -> nomic 0.625
summary "Debated moving deployments off Kubernetes to plain VMs...", 0.592 edge, 0.534; qwen3 0.815, 0.786, 0.644.

`memory_search` by meaning (facts are shared across the owner's sessions with `memory.visibility: owner`; without that setting
the search finds nothing, as designed):

| query | best hit | rel | the other two facts |
|---|---|---|---|
| how does the client settle what it owes | "The customer pays invoices by wire transfer on the first Monday of every month." | 0.532 (qwen3: 0.564) | 0.390 and 0.354 |
| dietary restrictions and medical sensitivities | "The user is vegetarian and allergic to shellfish." | 0.610 (0.676) | 0.401, 0.321 |
| no electric punishment devices for animals | "The user prefers reward-based training and never wants shock collars." | 0.547 (0.771) | 0.400, 0.357 |

The right fact was first every time, with a clear gap (0.14 to 0.25 on nomic). Keyword mode found nothing in all of them.

Observations (low): there is no relevance floor, so unrelated facts at 0.32 to 0.40 are returned whenever the limit allows; keyword
mode matches stopwords ("the database ran out of connections under load" hit "Cap the **the** batch concurrency..." at 0.167).

## 2. Summary prompts (`summarize`, `turnSummary`)

Script: `examples/LiveSummaries.ts <provider:model> [out.json]`: three conversations (a 4-message party chat; a 14-message coding
session with a 2,500+ character test log whose end, a pass count and a second failure, is past the 2,000-character cut; a 7-message
email task with a constraint and a later correction), `summarize` on each, the coding session in two halves (the second with
`previousSummary`), `turnSummary` on four turns, then one call each of title, factExtraction, memoryRecall, memoryResolve. Models:
`qwen3.5:4b` and `qwen3.5:9b` (Ollama). No Bedrock Claude (see above).

| | qwen3.5:4b | qwen3.5:9b |
|---|---|---|
| summarize calls / ms | 1 call each, 2.3 s to 5.8 s (10.9 s cold) | 1 to 2 calls, 8 s to 41 s |
| output tokens vs target (rough) | 69 to 134 out vs targets 264 to 284: all well **under**, never over | 74 to 79 vs 264 to 284 |
| `overBudget` | 0 of 5 | 0 of 4 (1 hard error) |
| tighten-once loop | never exercised (nothing was over) | never exercised |
| `##` sections present | **0 of 5** (one paragraph) | **0 of 4** |
| `keep_messages` | absent or empty in 4 of 5 (the first coding call had no key at all); it named a tool message once | `["a3","a4"]`, `["[b1] user: The test ...]"]`, `["[c1]"]` |
| repair calls caused | 1 (named a tool message `b3`) | 4 of 5 summaries needed a second call |
| hard failure | none | **`invalid_output` for the coding session**: `keep_messages names [b1] user: The test tests/auth/Refresh.test.ts is failing ... which are not ids of user messages` |
| JSON valid | 14 of 14 calls | 14 of 14 (trailing `"left_out": ","` once on 4b) |

Source tokens (rough) 157, 1,150, 295; targets 273, 275, 284. Note the target of the 157-token chat is **larger than its source**
(the 300 token floor), so the model is asked to write a longer text than what it summarises.

Checks against the decisions of `PROMPTS_AND_SUMMARIES.md`:

- **Quoted constraints**: "do not suggest anything that needs an oven" was paraphrased (4b: "no oven-based dishes can be served"); "Never
  use the word \"synergy\"" paraphrased on both ("excluding ... the word 'synergy'"); the correction "under 120 words" and "CFO" were
  kept on both. The constraint survives, the exact words do not (0 of 3 verbatim on both models).
- **`keep_messages` and the latest user message**: the latest was always kept (harness rule). The constraint messages (c1) and
  the correction (c5) were never named by either model, so the kept record loses them (`mustKeepOk` false). With only the
  latest message kept, "Never use the word synergy" is only in the model's paraphrase. A model that echoes the transcript line
  (`[b1] user: ...`, `[c1]`) fails the id check; one repair is allowed, and the repair often empties the list; 9b then failed the
  whole summary on it.
- **Identifiers**: kept paths and names (tests/auth/Refresh.test.ts, src/auth/Session.ts, Atlas, 1.2M, 1.5M, CFO); dropped line
  `88`, `expiresAt` in the full-session summary (4b), `Marta` in 4b's short chat is kept but "14 March" became "March 14th".
- **The cut tool result**: `…[N more characters not shown]` was never guessed: neither model stated the 118 passed / 2 failed / exit code
  that were past the cut (`guessed: false` on 5 of 5). Neither said that the output was cut either.
- **Update rule** (second half with `previousSummary`): both models carried the earlier cause forward and added the new facts; 4b added
  an invented clause ("correcting a previous misinterpretation of the field name").
- **Turn summaries** (qwen3.5:4b): 4 of 4 under the budget (target 60/161/60/60; 40/91/69/49 tokens; the second coding turn
  was 69 against 60: within the tolerance), they name the files, the tool, the line number and the user's correction, and none
  guessed the cut tail. 9b: 39, 105, 37, 51 tokens.

### Proposed wording fixes (not applied; `Prompts.ts` is the owner's)

1. **Make `keep_messages` required in the schema** (no `.default`, so the JSON schema that is shown lists it) and say it in the prompt:
   `"keep_messages": the ids of the person's earlier messages that hold a rule, a correction or the open request, copied exactly
   as in the square brackets: ["c1","c5"]. Ids only, user messages only, [] if none."`
2. **Never fail or empty a summary because of `keep_messages`**: strip a leading `[`...`]` and anything after the first `]`/space,
   and drop ids that are unknown or not the person's, silently (or list them in the result). Today a bad id costs a repair call and
   9b lost the whole summary. The summary text is what matters; the list is an extra.
3. **Sections** (0 of 9 on small models): in the prompt say that `summary` is Markdown and show the shape once:
   `"summary": "## Goal\n...\n## Instructions and preferences\n- \"<the person's exact words>\"\n## Progress\n..."`. A two-line
   example costs about 60 tokens and the 2,000 token ceiling has room.
4. **Quote rule**: replace "Quote the exact words of a rule." with `Copy each rule and each correction in the person's own words
   between quotation marks, for example: Never use the word "synergy". Do not paraphrase them.`
5. **Budget floor**: `target = min(max(min, ratio x source), source)`: a summary must not be told to be longer than its source (the 157
   token chat got 273).
6. **Cut output**: add one clause: `If a tool result is cut, write "output not available" next to that call` (neither model said so).

## 3. Fact extraction, recall, resolve, title (one call each, the email conversation)

| op | qwen3.5:4b | qwen3.5:9b |
|---|---|---|
| title | "Draft Portuguese Email" (0.5 s, 8 out) | "Atlas Migration Status Email Draft" (2.0 s) |
| factExtraction | 2 facts: "Budget status: 1.2M spent of 1.5M" (from c3, tags `budget, finance`), "Atlas migration has reached phase 2 ..." (from c2, tags `migration, status`); ids valid, tags lowercase; **missed the durable preferences** (Portuguese, never "synergy") | `[]`: found nothing worth keeping |
| memoryRecall | `["f1"]` (correct), 0.34 s | `["f1"]` |
| memoryResolve | `same: [f1]` (correct), 0.47 s | same |

Still well-behaved: JSON valid, ids and tag format fine. Extraction is conservative on small models.

## 4. Real CLIs over our MCP endpoint

Scenarios: `tests/bdd/plugins/SearchLive/CliMcp.feature` (`@live`, `LIVE=1`, skipped by default), script `examples/LiveSearchCli.ts`.
Setup: a scripted model writes session `s1` ("Our weekly rollout to the live servers happens every Thursday via the azure conveyor.");
session `s2` runs on the real CLI (our `claude_code` harness through the gateway on Ollama `qwen3.5:4b`) with the `tools-memory`
plugin mounted and only the four search tools allowed.

**Claude Code 2.1.331 on `qwen3.5:4b`, embedding none**: PASSED in 14 to 17 s. Calls made, in order:

```
session_search  {"mode":"keyword","query":"rollout"}                 -> hit on s1's first edge
session_read    {"session_id":"<s1>","scopes":["turn_full"]}         -> "turns":[ ... the user message and the answer ... ]
answer: "The tool you deploy with is the azure conveyor ..."
```

**Claude Code on `qwen3.5:4b`, embedding `ollama:nomic-embed-text`** (host `searchEmbedding` set, see defect 2): PASSED in 15.7 s:
`session_search {"query":"publish software customers tool","mode":"semantic"}` then `session_read`; answer "Software is published to
customers every Thursday via azure conveyor." The query shared no word with the stored sentence. The model took the `mode` value
from the prompt, but `semantic` was in the schema's enum it was shown (the plugin log line: `embedding ollama:nomic-embed-text:latest,
search modes hybrid, semantic, keyword, grep, glob`; with `none`: `keyword, grep, glob`).

Facts of the integration, from the runs:

- **Names**: the harness gives the CLI `mcp__atlas__<tool>` (`ClaudeCode.ts`); the events our side records are the plain names
  `session_search`, `session_read`. Codex's own built-in tools appear as `mcp__codex__list_mcp_resources`.
- **Schemas validate**: no `invalid_input` on any call; the arguments came through as JSON objects (arrays `scopes: ["turn_full"]`, `turn_ids`)
  with no Windows quoting problem: the prompt goes on stdin, the MCP calls are HTTP/JSON, the CLI config is a file.
- **Permission prompts**: none. `--permission-mode default` plus our permission-prompt tool approved the read-only search calls
  without a person; `--strict-mcp-config` and `--tools ""` keep the CLI's own tools out.
- **Size**: the first model call carries about 6,200 input tokens (the CLI's own prompt and the tools); later calls reuse the cache.
  On Ollama set `OLLAMA_CONTEXT_LENGTH=8192` (the scenarios do).
- **Time**: one search turn is 14 to 18 s on `qwen3.5:4b` (3 model calls: 2 tool calls, the answer).
- **Bedrock Claude**: not run (credentials).
- **Codex on `qwen3.5:4b` and `qwen3.5:9b`**: the real `codex` (codex-cli 0.161.0) started, reached the gateway and called its model, but the model only
  called Codex's built-in `mcp__codex__list_mcp_resources` (3 to 6 times, answers `{"resources":[]}`, then
  `list_mcp_resource_templates`) and never one of our tools, even when the prompt named `session_search`; the turn ended
  `budget_seconds` after 213 to 300 s with no answer. Whether our tools were offered to the model at all could not be told from
  here (the gateway does not log the tools it receives); small models may simply not use them. Also, `model.generated` of the
  Codex turn reports `inputTokens: 0, outputTokens: 0` for every call (the Claude turns report real numbers: 6,193 in / 89 out).
  Codex was the only CLI that could not be shown to call an MCP tool.

## 5. Timing and cost, for the numbers to set

| operation | latency | tokens |
|---|---|---|
| embed one short text (warm) | 60 to 160 ms | 3 to 10 in |
| embed batch of 10 edges (3 to 40 words) | 2.7 s (nomic), 3.5 s (qwen3-embedding 8B) | about 100 |
| drain of 16 owners (3 facts, 10 edges, 3 summaries) | 6.4 s (qwen3) to 11.8 s (nomic, cold load) in 3 calls | |
| cold load of an embedding model | 18 to 29 s | |
| `turnSummary` (qwen3.5:4b / 9b) | 1.1 to 2.4 s / 3.3 to 10 s | 308 to 1,165 in, 38 to 75 out |
| `summarize` (4b / 9b) | 2.3 to 11 s / 8 to 41 s, 1 to 2 calls | 630 to 1,581 in, 69 to 134 out |
| fact extraction / title / recall / resolve (4b) | 2.2 s / 0.5 s / 0.34 s / 0.47 s | 576 / 526 / 264 / 339 in |
| Claude Code search turn on 4b | 14 to 17 s, 3 calls | 6.2 k in, then cached |

Suggested values from these: drain batch 32 (default) is right for Ollama (a batch of 32 short edges is a few seconds); for Bedrock Titan
the family takes one input per call, so a batch is N sequential calls, so keep it at 16 and run the drain off the turn path. Summary
budgets: the small models write 70 to 130 tokens when told 270, so the 0.25 ratio is never reached by them and the 300-token floor is
the effective size; do not lower the ratio on their account.

## Defects, ranked

1. **High: a CLI harness built through `registryAgent` ignores the agent's model.** `packages/plugin-agent/src/Host.ts:160` calls
   `harnessFor(harnessId, { cwd })` only, so the model never reaches the CLI harness; the CLI runs on its own login (live: the turn
   answered as `claude-sonnet-5-5`, on the person's account, while the scenario said Bedrock Haiku / Ollama). The route works when the
   harness plugin row has `options: { defaults: { model: "<address>" } }` (the scenarios do that). Not fixed here: passing
   `model: spec.model` would send the stub scenarios' `fake:scripted` to a route that refuses it.
2. **High: no host wiring sets `SessionEnv.searchEmbedding`, and `memory.embedding` alone does not index history.** With only
   `memory.embedding` set, facts embed and `memory_search` works by meaning, while turn edges and summaries are never queued, so
   `session_search` in `semantic` mode answers `{"semantic":true,"hits":[]}` (observed live, first claude semantic run: the model
   told the person "no hits, I won't guess"). Proposed (done): one embedding setting feeds facts, edges and summaries. (A search-index backfill was tried and removed.)
3. **High: `summarize` fails the whole compaction over `keep_messages`.** A model that echoes `[b1] user: ...` or `[c1]` (9b did, 2 of 5)
   gets one repair; the repair often returns `[]` or repeats it, and the result is `invalid_output` (9b, coding session). Fix the
   parsing (strip the bracket form, drop unknown ids) as in 2 of the wording fixes.
4. **High: dense text overflows the model window**: the 20% margin over the rough counter is not enough for JSON, code or ids/hashes
   (every chunk `context_overflow` on nomic): such messages are never embedded.
5. **Medium: the model gateway's server dropped slow requests** (`Bun.serve() timed out a request after 10 seconds`, Bun's default
   idle timeout, seen with Codex on a 9b model and its 17,000 character prompt). **Fixed** (tiny, `packages/harnesses/src/model-gateway/Gateway.ts`,
   `idleTimeout: 255`; a file no other agent owns). The MCP endpoint (`packages/agent/src/tools/Serve.ts`) has the same default and
   was not changed (a tool call over 10 s with no bytes would be cut; none seen).
6. **Medium: small models ignore the summary's structure** (0 of 9 with sections; `keep_messages` omitted) and paraphrase quoted rules.
   Wording fixes above.
7. **Medium: Codex could not be shown to use our MCP tools**, and its model calls report 0 tokens (see 4).
8. **Low: no relevance floor** in `memory_search`; keyword mode matches stopwords; the rough counter overestimates English by 1.3x
   (about a quarter more embedding calls than needed); the compaction target can exceed its source for a short chat.

## Status after the fixes (branch `feature/live-fixes`)

Each fix has a scenario or test of its own (`tests/bdd/plugins/LiveFixes/*.feature`, `tests/core/ChunkingDense.test.ts`,
`tests/core/Summaries.test.ts`, `tests/agent/{ServeIdle,GatewayLog,CodexMcpTools}.test.ts`,
`tests/bdd/plugins/ModelGateway/ResponsesNamespaces.feature`).

1. **Fixed.** `registryAgent` passes the agent's model to the harness; a CLI harness that was not told a model refuses to be built
   (`HarnessRouteError`, "ambient login") unless its plugin row says `allowAmbientLogin: true` (the stub rows do; the model is then not forwarded).
2. **Fixed.** One embedding drives facts, turn edges and summaries: `createSessionEnv` fills `searchEmbedding` from `memory.embedding` (and the
   other way), `sessionEmbeddingOf(env)` reads either, `withSessionEmbedding(env, embedding)` changes both (unit path). A host has ONE `embedding` seam that the tools, the env and the drain
   all read (`docs/HOST.md`), so the two can no longer disagree.
3. **Fixed.** `keep_messages` entries are read as a bare id, `[id]`, `[id] role: text` or `id:`; an id still unknown after the one correction is
   dropped and listed in `droppedKeepIds`; the summary never fails over it. The schema shown to the model lists `keep_messages` as required.
4. **Fixed.** The chunker's default estimate prices identifiers, blobs and punctuation-heavy text (`ChunkTokens.ts`, constants and calibration there);
   the drain splits a chunk the model refuses as too long (up to three halvings of the window) and records the finer chunks; an owner is failed only
   if even the finest split overflows. English was not discounted: on nomic-embed-text it measures 1.14 to 1.18 real tokens per rough token (the 1.3x
   over-count of the report is the byte-pair tokenizer of qwen3-embedding on a repeated sentence).
5. **Fixed.** Summarize prompt v3 (Markdown shape shown, rules copied between quotation marks, ids only, cut output marked "output not available"),
   turn_summary v3 (same clause); ceilings kept (summarize 510 of 700, update rule 50 of 60, turn_summary 172 of 180 rough tokens). A target never
   exceeds its source (a 157 token chat is aimed at 157, not 273).
6. **Fixed.** The MCP endpoint has `idleTimeout: 255`. (A plain `fetch` was not cut at 11 s here, so this is defensive; a bare `Bun.serve` is.)
   The gateway reports each request's offered tools at debug level (`GatewayOptions.log`, or `MODEL_GATEWAY_DEBUG=1` to `console.debug`).
7. **Fixed, and it was ours.** Codex offers an MCP server's tools in a `{"type":"namespace","name":"mcp__atlas"}` tool; the Responses codec took only
   `function` tools, so none of ours reached the model (the log showed ten built-in tools and no `mcp__atlas__*`). They are now flattened to
   `mcp__atlas__session_search` and a call is written back with its `namespace`. Then `codex exec` refused the call ("MCP tool call requires
   approval, but approval policy is never"): the binding now sets `default_tools_approval_mode=approve` (only already-approved tools are offered).
   Verified with the real codex 0.161 against our gateway and MCP endpoint on a scripted model (`CodexMcpTools.test.ts`). The "0 tokens" were a turn
   killed at its budget: Codex prints usage only in `turn.completed`, which never came; a completed turn maps its usage (11 in, 3 out in the probe).
   Not re-run: a full Codex turn on a small Ollama model after the fix (the small model may still prefer `list_mcp_resources`).
8. **Fixed.** `memory_search` takes `min_relevance` (plugin option `minRelevance`); default 0.4 for words and 0.42 once the query was embedded, from
   the data above (right facts 0.53-0.77, unrelated 0.32-0.40, a one-in-six word hit 0.167); "out", "under" and similar are stop words; a
   `notice` says what was left out under the floor, or that the query had no distinctive words.

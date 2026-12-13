# Prompts and summaries: decisions

Status: **decision record and plan** (written with the prompt ids of 2026-12-01; P1a of UNIFIED_API_AND_SESSION_OPERATIONS_PLAN.md renamed them `op_<aspect>_<operation>`, see docs/CONFIGURATION.md). Research was done on 2026-12-01 from public sources (Codex at commit `aadf113`, Pi at
`71474f5`, Anthropic docs and the third-party Piebald extraction of Claude Code prompts at `a551a1b`, which is unofficial and
version-dependent). The verbatim prompts are in the research notes, not copied here.

## What the three harnesses do

| | Codex CLI | Pi | Claude Code / API |
|---|---|---|---|
| Summary shape | free text; four bullets: progress and decisions, constraints and preferences, next steps, critical data | fixed sections: Goal, Constraints & Preferences, Progress (Done, In Progress, Blocked), Key Decisions, Next Steps, Critical Context | nine sections in the extraction (request, concepts, files and code, errors and fixes, problem solving, **all user messages**, pending tasks, current work, next step with verbatim quotes), written after an `<analysis>` scratchpad |
| Addressed to | "another LLM that will resume the task" | "another LLM will use to continue the work" | the next model; custom `instructions` replace the default entirely |
| Length cap | none | none ("concise"); a response cut by the output limit is rejected, never saved | none in the current extraction; a "capped 2000-word" variant was removed |
| Incremental | no: one pass over the whole history | **yes**: previous summary in `<previous-summary>` with an update prompt | no |
| Kept verbatim | user messages, newest first, 20,000 tokens (64,000 remote) | everything after the cut point (20,000 tokens), never cutting at a tool result | recent turns; since 2.1.332 earlier user messages and closing replies replayed "as a record, not new requests" |
| Tool results | discarded, truncated at record time | cut to 2,000 characters in the summariser's input | old results cleared by rule; the summariser must say the output is "not available" and "not guess" |
| Per-turn summaries | none | only for a split turn (prefix prompt) and for branches | "recent messages" variant for partial compaction |
| Trigger | 90% of the window | window minus 16,384 reserve | at the limit; API default 150,000 tokens |
| Overrides | `compact_prompt` in config | `/compact <instructions>` | `/compact <focus>`, CLAUDE.md section, PreCompact hook |

None of them cuts a stored summary to a fixed length, and none states a word cap. Pi's rule that a summary cut off by the output
limit is rejected is the one safeguard worth copying.

## Decisions

1. **Never cut a summary to fit; ask for the right size instead.** The size is a token budget computed from the source with our
   tokenizer, told to the model, and checked with a tolerance. Over the tolerance: ask once to tighten. Still over: keep it whole
   and record that it was over. A summary stopped by the output limit is an error, not a stored text.
2. **Budget = clamp(ratio x source tokens, min, max)**, from `roughTextTokens`. Starting values (to tune): compaction ratio 0.25,
   min 300, max 6,000; turn summary ratio 0.20, min 60, max 800. `maxOutputTokens` for the call is the budget x 1.5 + 256, capped
   at the model's limit. These replace `max_words`, the 200-word default, the 80-word default, `TURN_SUMMARY_MAX_CHARS` and the
   512- and 1,024-token output defaults.
3. **Stored text is never cut and never dropped for lack of a screen.** The source messages are stored whole and unscreened, so a
   derived summary adds no exposure. The host's screen, when there is one, only redacts. The 500-character `MAX_STRING` stays for
   failure details only.
4. **Compaction is incremental**, like Pi: a previous summary goes in `<previous_summary>` and the update rule is added.
5. **Sections like Pi and Claude Code, in our order**: Goal, Instructions and preferences, Progress, Decisions, Facts and
   identifiers, Open questions, Next. Corrections and constraints are quoted. No `<analysis>` scratchpad: our calls return
   structured JSON, and the extra output would cost tokens for text we discard.
6. **A cut or cleared tool result must say so**, and the prompt says what the marker means ("output not available, do not guess").
   The 1,000-character silent cut in `transcript()` becomes a configurable limit (default 2,000, as Pi) with an explicit marker.
7. **The compaction summary keeps the user messages that matter, chosen by relevance, not all of them.** Claude Code lists every
   user message in the summary and Codex keeps them newest-first within 20,000 tokens. Ours: the model names, by id, the earlier
   user messages most relevant to the task at hand (constraints, corrections, the open request, a decision someone gave), in a
   `keep_messages` list of ids. The harness copies those messages verbatim from the store into the compacted context, after the
   summary and labelled as a record, not new requests. The model never retypes them, so they cannot drift (the same by-id pattern
   fact extraction and recall already use). Unknown or non-user ids are refused. The kept messages count against the summary's
   budget, whole messages only (one that does not fit is skipped and reported). The latest user message of the covered span is
   always kept.
8. **Prompt size policy: every system prompt is at most 2,000 tokens, aims for 1,000 or fewer, and as small as it can be.** An
   example is allowed when it earns its tokens. Each default prompt has a size-ceiling test. The compaction prompt, with the
   relevant-messages section, may grow to about 700 tokens.
9. **Operations with no counterpart in the three harnesses keep their prompts** (title, fact extraction, recall, resolve,
   classify, decide): they are small and well-bounded, and nothing in the research argues for changing their wording. Their
   input cuts (known facts 500 characters and 100 items, statements 500 characters, title `about` 4,000) become configurable
   limits with the current values as defaults, and the cut is marked.

## Prompt sizes, measured with `roughTextTokens`

| Prompt | Today | Proposed |
|---|---|---|
| summarize (compaction) | 97 | 342, about 700 with the relevant-messages section |
| summarize update rule (added when a previous summary exists) | none | 50 |
| turn_summary | 83 | 168 |
| title, fact_extraction, memory_recall, memory_resolve, classify, decide | 179, 164, 95, 168, 31, 42 | unchanged |
| preamble (added to every call) | 49 | unchanged |

The new compaction prompt is about 3.5 times the old one and is still small beside Claude Code's, which is several thousand
tokens. Each prompt's size is checked by a test against a stated ceiling, so a future edit cannot quietly double it.

## Proposed texts

See `packages/core/src/operations/Prompts.ts` after the work lands: `summarize` (with `$target_tokens`, `$update_rule`,
`$keep_rule`) and `turn_summary` (with `$target_tokens`, `$guidance`). Wording lives in one file, as before, and what is tested is
the contract: each renders with its parameters and declares exactly them.

## Prompts in the configuration

- **Folder:** `config/prompts/<prompt id>.md`, one file per operation, like `config/skills`. Front matter holds `description`,
  `parameters` (name, required, description) and `plain`; the body is the template. The file name is the operation's prompt id,
  `op_` and the operation in snake_case: `op_summarize`, `op_summarize_update`, `op_turn_summary`, `op_title`,
  `op_fact_extraction`, `op_memory_recall`, `op_memory_resolve`, `op_classify`, `op_decide`. `op_summarize_update` is the
  update rule of the summary (the `update_rule` parameter of `op_summarize`): plain text with no parameters.
- **Operations outside an agent** (the memory judge, the after-turn title/facts/turn summary of a harness with no graph, the
  permission check) read the same folder through `SessionEnv.prompts`, with the same precedence.
- **Forgotten parameters:** a file that declares none for an operation with required parameters, and uses none of them, is refused
  unless it says `plain: true`.
- **Kept messages are carried over** from one compaction to the next, from the summary's record (`AiSummarized.kept`), under the
  same budget (docs/COMPACTION.md, rule 11).
- **Inline:** a `prompts` option on the plugin row in `config/plugins.yaml` can give an operation's prompt as text.
- **Plugin:** a prompts plugin provides a `prompts` registry, watches the folder and follows edits live. A file that does not
  parse, is not named by a prompt id, or declares different parameters from the operation's, is refused and the previous prompt
  stays.
- **Precedence:** a session type's setting, then the configuration, then the built-in default.
- **Contract kept:** the preamble and the answer's schema are still added around any prompt, so a replacement cannot drop them.

## Cuts that remain, on purpose

Tool output 100,000 characters and 20,000 per code-sandbox stream; CLI harness replay 60,000 rough tokens; search scan bound 5,000
rows and 100,000 characters per text for grep. These bound cost and time, not what a summary may say.

## Packages

| # | Package | Owns |
|---|---|---|
| A | Prompts and budgets: new texts, `$target_tokens`, token budget helper, tighten-once rule, output-limit rejection, input cut limits made configurable and marked, size-ceiling tests | `packages/core/src/operations/*` |
| B | Prompts in config: `prompts` registry, plugin, `config/prompts/`, inline option, precedence, live reload, refusal rules | kernel, plugin package, agent host |
| C | Stored text: no cut, no drop without a screen, screen only redacts; summaries stored whole; migration of the settings (`maxWords` to the budget) | `packages/sessions` |

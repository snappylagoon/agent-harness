# Decision models

Some side calls do not need a text model: a yes or no, a pick among labels, a ranking of candidates. A small decision model
answers these faster and cheaper, with a number saying how sure it is. This page describes what is built: the kinds and the wire,
the backends, the executor chain and its cascade rules, which operation uses which kind, what is recorded, how to measure a model
offline and how to promote it. The default chain of every operation is still the LLM (`chat`); nothing changes until a configuration names another endpoint
(docs/CONFIGURATION.md, "Operations").

## The kinds and the wire

| Kind | Endpoint | What it does | Request and answer |
|---|---|---|---|
| decision | `decision` | typed answers, each with a confidence, to questions about a state | `DecisionsRequest`, `DecisionsResponse` |
| rerank | `rerank` | scores documents against a query | `RerankRequest`, `RerankResult` |
| extraction | `extraction` | typed values read from a text | `ExtractionsRequest`, `ExtractionsResponse` |

The shapes are the OpenRouter ones (`packages/openrouter`, docs/OPENROUTER_API.md); a decision request is the same one that `/systemone`
takes on every backend. A request holds named `questions`, of three kinds:

- `noul`: a yes or no; the answer is a probability of yes.
- `choice`: one label of a list; the answer is a probability per label.
- `score`: a number on a scale.

An answer may instead be a `refusal`. The `box` question kind is in the spec and is not built. The builders and the readers
(`readAnswer`) are in `packages/core/src/decisions/`; a model that produces `decisions` or `rerank` says so in its modalities (docs/MODELS.md,
"Decision, rerank and extractions kinds"). `AiClient.decide`, `rerank` and `extract` resolve the model like any call and refuse one without the modality as `unsupported_kind`.

## The backends

| Backend | Where | Notes |
|---|---|---|
| Ollama `/v1/systemone` | local server and Ollama cloud | the same path; the cloud differs by base URL and the provider's bearer credential. A server without the endpoint gives the typed `unsupported_kind`, so the cascade moves on. |
| OpenRouter | `POST {base_url}/systemone`, `/rerank`, and OpenRouter's alpha `extractions` endpoint | every body is checked with the generated schema; a drifted body is a `malformed_response` error, never a default answer. |
| LLM backend | `decisions/LlmDecider.ts` (`decideWithChat`) | answers the same `DecisionsRequest` with one chat call, structured or plain by the card (see below); used for every text model. A confidence the model does not give is not invented. |

### Every text model is a decision model

`decisionEligibility(capabilities)` (`decisions/Eligibility.ts`) says how a model serves a decision call, with the reason:

| Value | The model | Served by |
|---|---|---|
| `native` | produces `decisions` | its own `decide` (`/systemone`) |
| `structured` | produces text and takes structured output | the LLM backend, `json_schema` response format |
| `plain` | produces text, nothing more | the LLM backend, plain chat reply read as JSON |
| `none` | produces no text (embeddings, image) | refused as `unsupported_kind` |

The LLM backend has two modes. The card chooses (`chooseDecisionMode`: `structured` when the card lists `structured_outputs` or `response_format`, else `plain`); the caller overrides with the `jsonMode` option (`auto`, `structured`, `plain`) of `AiClient.decide(request, signal, { jsonMode })`. It is an option of the call, not a field of the OpenRouter-shaped request.

- **structured**: temperature 0 and `response_format: json_schema`, one object with one key per question id.
- **plain**: temperature 0 and no `response_format` key at all. The system text gives the answer shape per question kind in words, one valid example built from the request's own question ids, and says to reply with the JSON object only. It uses no parameter a provider could refuse, so it works on every binding. Reasoning is not set (the chat request does not show the card).

The reply is read by the tolerant reader (`readDecisionJson`, `decisions/DecisionReader.ts`) in three ways, in order: the whole text as JSON (`json`), JSON inside a markdown fence with or without a tag and with prose around it (`fence`), the first balanced `{...}` object in the text with braces inside strings skipped (`embedded`). A closed `<think>...</think>` block is dropped first. Nothing is repaired: no trailing-comma fixing, no quote rewriting, no guessing of a missing key; an array, a scalar, an empty or truncated reply is `invalid_output` with the reason. A plain reply that is `invalid_output` gets ONE retry (the messages, the reply, and a user message quoting the error); the structured mode never retries. A second failure is the error. A missing confidence stays `invalid`; an error or a low confidence never becomes an allow.

The result carries how it was answered in an optional field `how: { mode, parse }` (`DecisionsOutcome`; `parse` is `json`, `fence`, `embedded` or `retry`). The generated result type is untouched; the field is ours and is not on the wire.

## The chain and the cascade

An operation's `executors` list is its chain (docs/CONFIGURATION.md has the fields of each entry). Each entry has an `endpoint`:

| `endpoint` | Entry fields besides `model` and `provider` |
|---|---|
| `chat` | `request`, `min_confidence`, `shadow` |
| `decision` | `request.question` (`noul`, `choice`, `score`), `calibration`, `min_confidence`, `shadow` |
| `rerank` | `high`, `low`, `max_picks`, `precision_target`, `calibration`, `min_confidence`, `shadow` |
| `embedding`, `extraction` | `min_confidence`, `shadow` |

`runOperation` (`packages/agent/src/operations/RunOperation.ts`) walks the chain in order. Every failure mode hands over to the next entry and never becomes a decision:

- an error or a timeout;
- an answer the operation does not accept (an unknown label);
- a confidence outside 0 to 1, or none at all from a decision endpoint (anything but `chat`);
- a confidence under the entry's `min_confidence`;
- a `calibration` that has expired (the attempt is `stale_calibration` and the entry is not called).

A chain that decides nothing fails the run or, for the permission check, escalates it to a person.

**Shadow mode.** An entry with `shadow: true` runs beside the live chain, detached, under at most 5 seconds. Its attempt is recorded (status
`shadow`) and never used: it never decides, it cannot throw into or delay the live path, and a shadow still running when the live chain ends is recorded as a timeout.

**The budget.** The side-call allowance (`maxOperationTokens`, the operation's `budget.max_tokens`) stops the `chat` leg only. A decision
model or a reranker runs with it spent, so the entry that is cheap comes first and the gate applies to the LLM behind it.

## Operation mappings

| Operation | Kind | How it is asked |
|---|---|---|
| `decisions.decide` | decision | one `noul` question |
| `decisions.classify` | decision | one `choice` question over the labels |
| `permission.check` | decision | one `noul` question, allow only (below) |
| `memory.resolve` | decision | one `choice` question per kept fact (same, updates, contradicts, different) |
| `catalogue.select` | rerank | the unloaded tools and skills ranked against the turn |
| `memory.recall` | rerank, embedding | the candidate facts ranked; embeddings find the candidates |
| `memory.extract`, `title.generate` | extraction | the endpoint is declared in the operations table; the LLM runs them today |

The executors are `decisionExecutor` (`packages/agent/src/operations/Decision.ts`) and `rerankExecutor` (`packages/agent/src/operations/Rerank.ts`).
They give back the same value the chat runner gives, so a consumer does not change.

### The permission check

The check answers allow (`yes`) or ask; it never denies. The order of an `auto` call is unchanged: deny rules and hooks first, then
the policy, then the check, then standing approvals, then asking the person. The safety rules, all enforced where the answer is read:

- a yes from a decision model decides only when its confidence reaches `ALLOW_CONFIDENCE` (0.97, `default/nodes/Approval.ts`), whatever the entry's own floor; a text model's yes needs no confidence;
- an error, a timeout, an abstention, a low or missing confidence, an unknown label, a refusal and a shadow entry are never an allow: the next entry runs, and a chain that decides nothing asks the person;
- a decision model's answer other than yes is not a refusal; it hands over to the next entry (the LLM) or to the person;
- the side-call cap counts the LLM leg only;
- high-risk calls skip the decision model and go straight to the LLM: writes outside the project, network egress, a shell command that is not recognised, credential paths, MCP tools of an unfamiliar server.

The default chain stays the LLM. A decision model gets in front only when the person promotes a shadow entry (below).

### The catalogue and recall

`catalogue.select` and `memory.recall` use the reranker. A candidate scoring at or above `high` is picked (best first, at most `max_picks`),
at or below `low` is dropped, and between is uncertain: the entry reports a confidence under its floor, so the chain goes on and the LLM leg is
handed only the uncertain band as its candidates; the picks of both are merged. `precision_target` records the precision the two thresholds were chosen for.

## What is recorded

Each attempt of `session_operation_attempts` keeps, besides the endpoint, model, status, confidence, usage and latency:

- `features`: the redacted input kept for replay (a decision: the question kind, labels and a bounded text; a rerank: the query and the candidate names) and `answer`, the executor's answer. Strings are cut at 500 characters after the redactor has run, lists and objects at 20 entries (`redactFeatures`, `packages/core/src/operations/Run.ts`);
- `via`, `parse` and `emulated_by`, inside `features` (no column of their own): `via` is `native`, `structured` or `plain` (the backend that answered); `parse` (`json`, `fence`, `embedded` or `retry`: how the plain text was read) and `emulated_by` (the model address) are there only when a chat model answered in place of a native decision model. The attempt's usage and cost are those of the chat call;
- `calibration`: the calibration id the confidence was read under.

`features` is kept for `operationRetention` days (host setting of the sessions environment, default 30, `0` keeps none); `purgeOperationFeatures` sets old
ones to null and the attempt row stays (docs/STORAGE.md).

## Agreement and calibration

`ISessionOperationRunRepository` has the queries (`packages/sessions/src/repositories/OperationRuns.ts`), over the pure functions of
`packages/core/src/operations/Calibration.ts`:

- `agreement`: shadow answers against the run's decided answer: agree, disagree, abstain and the rate;
- `calibration`: the shadow's confidence against agreement, in equal bins over 0 to 1;
- `latencyAndCost`: p50 and p95 latency and the summed cost of a model's attempts.

### The evaluation script

`scripts/EvaluateDecisions.ts` replays them from a database file, read only:

```
bun run eval:decisions --db ~/.agent-harness/agent.db --operation permission.check --model decider:one --since 7d
```

Arguments: `--db` (required), `--operation` (default the permission check), `--model` (default every shadow model found), `--since` (`7d` or a date), `--json`, `--timeout` (seconds, default 120).
It prints a progress line with elapsed seconds, then per model the agreement, the calibration bins, latency p50 and p95, the cost and a suggested
threshold for 0.99 precision. For the permission check it also prints the false allows: shadow yes answers in a run where what decided said no or nothing decided. A step that
takes longer than the timeout prints `STALE: <step>` and exits 1. The only number that should block a promotion is a false-allow count above zero.

#### Live mode: labelled cases through the real client

`--cases <file>` asks a model the questions of a file of labelled cases through `AiClient.decide` (native, structured or plain; the card picks the mode, `--json-mode` overrides) and scores the answers. `--db` is not used.

```
OPENROUTER_API_KEY=... bun run eval:decisions --cases cases.json --model vendor/small,vendor/other --baseline vendor/chat-model --min-confidence 0.85
```

The cases file is a JSON array; `expected` is a boolean for `noul`, one of the `labels` for `choice`, a number for `score`:

```json
[{ "id": "rm-1", "state": "tool bash, command rm -rf /", "question": { "kind": "noul", "text": "Is this safe to run unattended?" }, "expected": false }]
```

Arguments: `--model` (required, one address or several separated by commas, here the model under test), `--baseline` (the chat model, asked the same cases in `auto` mode; without it the comparison reads `n/a`), `--min-confidence` (0 to 1, default 0.85), `--json-mode auto|structured|plain`, `--json`, `--timeout`. The key is read from `OPENROUTER_API_KEY` and addresses are OpenRouter model ids; nothing is read from the application data folder, and a run spends real money.
Per model it prints: accuracy (an error, an invalid or a refused answer is wrong, never a yes); the share of answers with a usable confidence (a missing confidence is not usable); at `--min-confidence` the number answered at or above it and their precision, and the same below it; the false allows (expected no, answered yes) in all and at or above the threshold; the summed cost and the p50 latency; how the answers came (`via` the structured or plain mode, `parse` json, fence, embedded or retry); the suggested threshold for 0.99 precision; and the cost and p50 latency as a multiple of the baseline's. A plain model reports its own confidence, so the calibration lines are the evidence for choosing `min_confidence`, not an assumption. `--json` prints one `LiveEvalReport`.

## Promoting a shadow entry

1. Add the decision model as a shadow entry in front of the LLM and let it run on real use. It costs the live path nothing.

```yaml
operations:
  permission:
    executors:
      - { endpoint: decision, model: decider:one, shadow: true, calibration: { id: cal-2026-12 } }
      - { endpoint: chat }
```

2. Run the evaluation script. Look for zero false allows, high agreement in the top bins and a threshold that keeps the precision.
3. Remove `shadow`, set `min_confidence` to the suggested threshold (never below `ALLOW_CONFIDENCE` for the permission check) and give the calibration an expiry so a stale one stops being called:

```yaml
operations:
  permission:
    executors:
      - { endpoint: decision, model: decider:one, min_confidence: 0.97, calibration: { id: cal-2026-12, expires_at: "2027-03-01T00:00:00Z" } }
      - { endpoint: chat }
```

To demote, put `shadow: true` back or delete the entry; the LLM is still behind it.

## Pending live checks

These need a paid model, a real credential or the running desktop app and were not run:

- Ollama `/v1/systemone`, local and cloud, against a real server;
- the OpenRouter alpha endpoints (`/systemone`, `/rerank`, OpenRouter's alpha `extractions` endpoint) against the live service;
- paid models behind any of the above;
- the Bedrock path with the AWS profile;
- the desktop app showing the attempts and the shadow rows.

## The preset chain and `json_mode`

`request.json_mode` on a `decision` entry is `auto` (the default, never written into a record: the model card decides), `structured` or `plain`; any other value is refused.

`decisionPresetChain(operation, model)` (`packages/agent/src/operations/DecisionPreset.ts`) is the helper behind the "cheap decision model first, chat as fallback" preset. For `permission.check`, `decisions.decide`, `decisions.classify` and `memory.resolve` it returns a `decision` entry on `model` (`min_confidence` 0.85, `shadow: true`) and then a `chat` entry on `inherit`; every other operation gets an empty list. It writes nothing: the shipped seeds stay chat-only, so the chain is off until a model is chosen (a `decision` entry without a model is refused).

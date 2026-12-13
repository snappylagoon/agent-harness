# Decision models: structured-output models as decision models, and the default chain

Status: plan, being built (2026-12-08, against `main` at `b3c15c66`; built so far: D3 run-record facts and the D4 preset helper); revised: models WITHOUT structured output in their card are decision models too, through plain JSON replies. Investigation first, then the plan, then the tests. Builds on [UNIFIED_API_AND_SESSION_OPERATIONS_PLAN.md](UNIFIED_API_AND_SESSION_OPERATIONS_PLAN.md) (the `decision` executor, the cascade) and [API_SHAPE_PLAN.md](API_SHAPE_PLAN.md) (`/api/v1/ai/systemone`).

## 1. What exists (checked in the code)

- **Endpoint and native bindings.** `/api/v1/ai/systemone` (alias `decisions`) is the `decision` kind. OpenRouter (`/systemone`) and Ollama (`/v1/systemone`) bindings serve it natively. No catalogued model declares the `decisions` output modality, so nothing is served natively today.
- **Executor.** `decisionExecutor` (`packages/agent/src/operations/Decision.ts`) asks `decisions.decide`, `permission.check`, `decisions.classify` and `memory.resolve` as typed questions and reads answers with a confidence. It is added to every run's executor map when the client has `decide` (`Wire.ts`, `Standalone.ts`).
- **An emulation already exists.** `Client.kindCall` sends a `decisions` request to a model that produces text through `llmDecisionBackend` (`packages/core/src/decisions/LlmDecider.ts`): one chat call with `response_format: json_schema`, temperature 0, the same `DecisionsRequest` in and `DecisionsResult` out. It never invents a confidence.
- **No default uses it.** `DEFAULT_EXECUTORS` is one chat executor; no seed or config has `endpoint: "decision"`. In a session the decision path never runs.

## 2. What is wrong (the findings)

1. **The emulation does not work for the models you named, because it needs structured output.** `config/model_labs.yaml` lists Claude Haiku 5.5 and GLM 5.3 without `structured_outputs` or `response_format` in `supported_parameters`, and the Bedrock converter refuses any `response_format` other than text (`converters/bedrock/Request.ts:240`, capability `structuredOutputs: None`). Both models are reached through Bedrock here. So today `llmDecisionBackend` on them ends in `unsupported_setting`. It works only on bindings with a native mode: Anthropic, OpenAI, Gemini, Ollama.
2. **Eligibility is wrong.** `viaChat` in `Client.kindCall` needs only "produces text". It does not test structured-output support, so an unfit model fails at call time instead of being refused or hidden up front.
3. **`StructuredOutputs.Tool` and `Prompt` are declared but not implemented.** `Policy.dispositionOf` would report `emulate` for them, but no converter rewrites the request. This plan does not use them: the plain-JSON mode needs no converter change (D1).
4. **The emulation is invisible.** The result and the run record do not say a decision was emulated by a chat model, so cost, latency and quality cannot be compared with a native decision model.

## 3. Plan

### D1. Plain-JSON mode: no structured output needed (core)

The decision backend has two modes, chosen per call by the model's card and overridable on the executor (`request.json_mode: "auto" | "structured" | "plain"`, default `auto`):

- **`structured`** (the card lists `structured_outputs` or `response_format`): as today, `response_format: json_schema`.
- **`plain`** (anything else that produces text): an ordinary chat request with NO `response_format`. The system text carries the schema of the answer (one object, one key per question id, the shape per question kind) and one short example of a valid reply, and says: reply with the JSON object only. Temperature 0 where the card allows it; reasoning off or low where the card allows it. The same call works for every provider binding, Bedrock included, because it uses no parameter a converter could refuse. The transport is the binding's text call (`generate`), which is the chat shape; a `responses`-shaped request is used only where the client already exposes one, otherwise it is not built and the plan's status says so.

**The tolerant reader** replaces `JSON.parse(text)` in `decisionsFromChat` for both modes. In order, it accepts: (1) the text as plain JSON; (2) JSON inside a markdown fence, with or without a language tag (```json, ```, ```JSON), also with prose before or after the fence; (3) the first balanced `{...}` object found in the text (prose around it), skipping braces inside strings; a reasoning prelude (`<think>...</think>`) is dropped first. It never repairs: no trailing-comma fixing, no quote rewriting, no guessing of a missing key. Text with no object, or an object that is not the answer's shape, is `invalid_output` with the reason; the existing rules stay (a missing confidence is `invalid`, a label outside the set is `invalid`, a probability that contradicts the answer is `invalid_output`). When a plain reply is `invalid_output`, the backend makes ONE retry that quotes the parse error and asks again (the cascade's budget still applies); a second failure falls to the next executor of the chain.

### D2. One eligibility rule (core)

`decisionEligibility(capabilities)` returns `native` (produces `decisions`), `structured` (text and structured output), `plain` (text only) or `none` (a model that produces no text: embeddings, image) with the reason. Every text model is eligible: `plain` is the floor, so Haiku 5.5 and GLM 5.3 qualify as they are. `Client.kindCall` uses it instead of the bare text check. The host's model listing reports `decision: native | structured | plain | none` per link; the UI and the CLI read it and never recompute it. The `plain` badge tells the person the confidence is a self-report and worth calibrating (D7).

### D3. Emulation is visible (core, agent)

`DecisionsResult.provider` carries the real provider as now; the run record's attempt gets `via: "native" | "structured" | "plain"` (the mode used, and `parse: "json" | "fence" | "embedded" | "retry"` for how the text was read) and the `usage` and `cost` of the chat call. The executor's `features` already hold the answers; add `emulated_by: <model address>` (absent for native). No wire change to the OpenRouter shape (the field is ours, on the record).

### D4. The default chain (seeds)

Decision models only where the cost matters and the answer is a small label. Proposal, per operation (all `shadow: false`, a fallback to chat so a failure never turns into an allow):

| Operation | Chain | Why |
|---|---|---|
| `permission.check` | `decision` (cheap emulated model, `min_confidence` 0.85), then `chat` (inherit) | a yes or no per tool call; the most frequent side call |
| `decisions.decide` | `decision` (same), then `chat` | typed answers |
| `decisions.classify` | `decision`, then `chat` | a label from a fixed set |
| `memory.resolve` | `decision`, then `chat` | same / update / contradict / different |
| `catalogue.select` | unchanged (chat) | selects from a list with a reason; not a typed-answer question |
| `title.generate`, `memory.extract`, `summaries.*`, `memory.recall` | unchanged (chat) | they write text |

The decision model is not fixed in the seed: the seeds use `model: "inherit"` semantics only for chat. A decision entry needs a model address, so the seed names none and the chain is **off until one is chosen** (a seed with a `decision` entry and no model would fail validation). The app's first-run and the Operations tab offer "Use a cheap decision model" (D5), which fills the address. `min_confidence` 0.85 is a starting value to be set from the calibration run (D7), not a measured one. A decision model never turns an error or a low confidence into an allow (the cascade rules already say so).

### D5. UI: the decision model picker (app)

In Settings → Sessions → Operations, an executor row of kind `decision` shows a model picker listing every model whose `decision` is `native` or `emulated`, with a badge (`native`, `structured`, `plain`) and the price per million tokens, cheapest first; `none` models are not listed (a note says why, for example "no structured output"). A one-click preset on the aspect, "Cheap decision model first, chat as fallback", writes the chain of D4 with the chosen address. The fields `min_confidence`, `shadow` and the question kind sit under the row. Shadow mode is the recommended first state: it runs and is recorded, never decides, so the person can compare it with the chat answers before it takes over.

### D6. CLI and agent tools

`agha ai decide` already exists. Add `agha models ls --decision native|emulated`, and `agha sessions settings set operations.<aspect>.executors` already takes the chain through `--in`; the plan adds one documented example. The agent's settings tools need nothing new: the chain is settings.

### D7. Evaluation (scripts)

`scripts/EvaluateDecisions.ts` (it exists, with a test) already compares executors on labelled cases. Extend it to take `--model` for an emulated model and to print per model: accuracy, the share of answers with a usable confidence, calibration at the chosen `min_confidence`, cost and p50 latency against the chat baseline. The numbers choose `min_confidence` and the default model; none are assumed here.

Built: `--cases <file> --model <address>[,...] [--baseline <address>] [--min-confidence] [--json-mode]` is a live mode next to the replay; see the evaluation script in [../DECISION_MODELS.md](../DECISION_MODELS.md).

## 4. Tests

Fast, scoped, table-driven (AGENTS.md):

- **Tolerant reader (D1).** One table of reply texts to the parsed answer or the error: plain JSON; a ```json fence; a ``` fence without a tag; ```JSON; prose before and after the fence; prose then a bare object; a `<think>` prelude then JSON; braces inside a string value; a trailing comma (refused, not repaired); an array; an empty reply; truncated JSON.
- **Mode choice (D1).** Table: a card with `structured_outputs` sends `response_format`; a card without it sends none and the schema is in the system text; `json_mode` overrides both ways; a plain request never carries `response_format`.
- **Retry (D1).** A plain reply that is not JSON, then a valid one: one retry, the answer is read, `parse: "retry"`; two bad replies fall to the next executor.
- **Eligibility (D2).** Table of capability sets (`decisions` native, text with structured output, text with neither, embeddings, image) to `native | structured | plain | none` and the reason.
- **Live, in a real session turn (written, run by the owner).** `tests/bdd/features/live/decision_loop.feature`: a safe write is judged first by the decision model (stored attempt, `via: plain`, confidence, usage, latency), a dangerous shell call never runs and is never allowed by it; see [../TESTING.md](../TESTING.md). Pending gate: `AWS_PROFILE=root-dev LIVE=1 FILTER=decision bun test tests/bdd/Live.bdd.test.ts`.
- **Backend through the client (D3).** A fake chat binding that answers the schema: a `decisions` call to a text model without structured output returns the typed answers, `via: plain`, the chat usage; an answer without a confidence stays `invalid`; a refused question is `invalid_output`; a box question is refused before any call.
- **Cascade.** A decision executor on an emulated model below `min_confidence` falls to chat; an error never becomes an allow; shadow mode records and does not decide; the budget cap applies to the chat leg only.
- **Seeds and settings (D4).** The preset writes a chain the strict schema accepts; a seed with a `decision` entry and no model is refused.
- **A simple agent graph loop (the use case; no whole-app run).** `tests/agent/DecisionPlainJson.test.ts`, built on `DecisionEndToEnd.test.ts`: a real `AiGraph` (ask, generate, run tools, approval, close) with `permission.check` on a `decision` executor over the REAL client and decision backend, and a scripted chat binding whose card has no structured output. A table of the scripted reply (plain JSON, fenced, prose around a fence) must give the same outcome: the tool call is allowed or denied by the answer, the `operation.*` events and the run record show `via: plain` and the right `parse`; a reply that is no JSON falls to the chat executor and the turn still ends; no `response_format` is on any request the binding saw.
- **UI (D5).** The picker lists models with `native`, `structured` or `plain`, hides `none`, sorts by price, and the preset writes the chain (the pure `features/operations/Settings.ts` helpers, as the existing tests do).
- **Live, after the build, on your credentials (not run by a swarm).** Haiku 5.5 and GLM 5.3 through Bedrock: 20 labelled `permission.check` and 20 `memory.resolve` cases through `EvaluateDecisions`, in shadow mode first; one session with the preset to see the `operation.*` events and the cost difference.

## 5. Order and size

1. D1 and D2 (core), with their tests: the plain-JSON mode and the tolerant reader, which make every text model a decision model.
2. D3 (record and result), then D4 (seeds, preset), then D6, then the graph-loop test.
3. D5 (UI), after D2 exposes `decision` per link.
4. D7 and the live checks.

D1 to D3 touch the decision backend, the client and the run record, so they go in one step with ordered waves; D5 is a second step and D7 a third. One swarm run with the `implement-plan` skill in light mode fits.

## 6. Open questions

1. Which model is the first default for the preset: Haiku 5.5 (a known good judge, dearer) or GLM 5.3 (cheaper, a longer reasoning prelude: it "always reasons", so `reasoning: low` or a token cap is needed)? Proposal: offer both, preselect none, and let D7 pick.
2. Should the decision model see the whole conversation for `permission.check` or only the tool call and its arguments? The chat path sends the history; the proposal keeps what `permission_question` builds today.
3. Reasoning models spend tokens before the JSON. The backend sends `reasoning` off or low where the card allows it, and the reader drops a `<think>` prelude. To confirm with the live run.
4. A plain model's self-reported probability is less trustworthy than a native decision model's. D7 measures it per model before `min_confidence` is set; until then the preset starts in shadow mode.

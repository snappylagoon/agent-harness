# DeepSeek tool calls shown as text (DSML), and the step limit

Status: built (2026-12-03, branch `feature/max-steps`, from `0fc53a8`). The parser registry and the binding hook are in the code; what could not be checked is listed at the end.

## The report

A desktop chat turn ended with

```
Let me also create a brief instructions file:
<｜DSML｜function_calls
<｜DSML｜function_calls
Ran write_file
Out of steps: 10 of 10 used. Raise max_steps, or ask for less at once.
stopped: out of budget
```

Two questions: why is DeepSeek's tool-call markup in the text, and why did the turn stop at 10 steps with no way to change it.

## 1. The markup (live evidence)

DeepSeek V3.2 is served on Bedrock as `deepseek.v3.2` (`config/model_providers.yaml`, provider `bedrock-eu-north`, card in `config/model_labs.yaml`). Its tool-call
syntax is DSML: `<｜DSML｜function_calls>`, `<｜DSML｜invoke name="...">`, `<｜DSML｜parameter name="..." string="true">...`. The characters are the full-width bar U+FF5C.

What the request looks like (`packages/core/src/bindings/bedrock/Converse.ts`, `converseRequest`): the tools are declared in `toolConfig.tools[].toolSpec` with
`name`, `description` and `inputSchema.json`; `toolChoice` is sent only when the caller asks for one; no `additionalModelRequestFields` for a non-Claude model.
That is the shape Converse documents, and Pi's Bedrock adapter (`references/pi-mono/packages/ai/src/api/bedrock-converse-stream.ts`, `convertToolConfig`) declares tools the same way.

Run against the real service with the dev SSO profile (3 + 4 tiny calls, `eu-north-1`, `deepseek.v3.2`, a `write_file` tool, a prompt asking for two files):

| Call | Result |
|---|---|
| `aws bedrock-runtime converse`, 3 times | each answer: a text block `...\n\n<｜DSML｜function_calls` **followed by real `toolUse` blocks** (two `write_file` calls, valid arguments), `stopReason: tool_use` |
| through our client (streaming, `AiAgent`), 4 runs | the same: the assistant message holds `text` ending in `<｜DSML｜function_calls`, then `tool_use`, then an empty text; the tools ran, the turn completed |

So the calls were made and run. **Root cause: Bedrock's server side parser turns the model's DSML into `toolUse` blocks but leaves the opening marker behind in the text block.**
It is not our declaration (it is the documented shape, and the calls arrive structured), not `toolChoice`, not parallel calls (it happens with one and with two), and not
the card: `supported_parameters` lists `tools` and `tool_choice`, and both work. In the user's turn the two stray lines were two such leaks over two steps; the step
count was real tool work (`write_file` calls), which is why the turn reached 10 steps.

A call the service fails to parse would stay whole in the text and the turn would end with no call made. That was not seen in the live runs; it is what the tests
simulate (a whole block with no `toolUse`, a block cut off, a block with an unknown tool).

## What Pi does

Read `references/pi-mono/packages/ai/src` (MIT, read-only; no code copied):

- DeepSeek is an `openai-completions` provider (`providers/deepseek.ts`, `deepseek.models.ts`), reached through DeepSeek's own API, which returns `tool_calls` already structured.
  Its DeepSeek compat flags (`isDeepSeek` in `api/openai-completions.ts`) are about reasoning (`thinking` plus `reasoning_effort`, `reasoning_content` replayed on assistant messages), not about tool markup.
- There is no handling of DSML, `function_calls` or tool calls written as text anywhere in `packages/ai/src` (searched for `dsml`, `function_calls`, `tool.*as text`).
- DeepSeek on Bedrock has no special case there: `amazon-bedrock.models.ts` has no DeepSeek entry, and the Converse adapter declares tools as above.
- A comment in `openai-completions.ts` notes that sending assistant content as an array of `{type: "text"}` objects makes DeepSeek V3.2 behind NVIDIA NIM mirror that structure in its output; assistant content is
  always a plain string there. Our Converse request sends text blocks, which is the wire shape and not the same hazard.

What is different here: Pi meets DeepSeek on its own API, where the markup never reaches the client; we meet it on Bedrock, where the leak is the service's. Pi therefore has nothing to port;
the registry below is ours.

## The fix

`packages/core/src/generation/TextToolCalls.ts`: a registry of per-family text tool-call parsers (`TEXT_TOOL_CALL_PARSERS`; DSML for any model id containing `deepseek` first, the next family is one more entry)
and `repairTextToolCalls(generation, context)`, applied to the terminal generation of the Bedrock stream (`repairedStream`, one wrapper in `BedrockConverseBinding.stream`; the only edit in the binding).

| The text of the answer | Result |
|---|---|
| no markup, or a model with no parser | untouched |
| markup beside real tool calls (the case seen) | the marker is cut out of the text; the real calls stand |
| a whole `function_calls` block and no real call | read into `tool_use` parts (stop reason `tool_use`): only declared tools, known argument names, required ones present, values typed by the tool's schema (`string="false"` values are JSON) |
| a marker alone, a block cut off, text inside the block that is not an `invoke`, an unknown tool, a missing or mistyped argument | the error `tool_call_as_text`: "The model wrote a tool call as text and it could not be parsed (why); nothing was run." Not retryable, no step counted |

Limits: the text had already been streamed to the chat when the answer ended, so a person sees the marker live and not in the stored message; a family that writes calls some other way (DeepSeek V3.1's
`<｜tool▁calls▁begin｜>`) needs its own parser. The tool inputs are still validated by the engine when the call runs.

Tests: `tests/core/TextToolCalls.test.ts` (untouched text, leaked marker, one call, two calls with a typed argument, seven refusals).

## 2. The step limit

The 10 comes from `AI_LOOP_BUDGET_DEFAULTS.maxSteps` (`packages/agent/src/records/Context.ts`), the code default; nothing in the seed or the app set it, and the Session types editor was a raw JSON box.
Just setting `agent.budget.maxSteps: null` on the type did **not** work, which the first host test showed: a turn's settings are the type's `config.agent` **narrowed** by the request (`turnSettings`),
and the agent then narrows those again against its own (`aiAgentConfigNarrowedBy`: a request's `null` leaves the agent's limit, and the smaller number wins), so a type could only lower the 10.
`withTypeLimits` (`sessions/Runtime.ts`) now lays the type's `agent.budget` over the agent's settings when the agent is built (the host's `agent` option and `SessionAgentSource`), which makes the type the layer that can raise or switch off a limit, as docs/CONFIGURATION.md always said.

Seeded `chat` has `agent.budget.maxSteps: null`; the old seed is listed in `supersedes`, so `seedSessionTypes` upgrades a database still at it and leaves an edited one (tests `tests/sessions/SeedChatSteps.test.ts`).
A 12-step tool loop on the seeded type completes; numeric limits 3 and 5 still stop at 3 and 5 steps (`tests/host/ChatSteps.test.ts`).

## Not verified

- The Rust shell and a packaged desktop build were not run; the compiled sidecar was.
- Only `deepseek.v3.2` in `eu-north-1` was run live. Other DeepSeek-family models on Bedrock, or a case where the service leaves a whole block as text, were not seen.
- `config.explain` source info is not shown in the editor (each limit would be one call); the layer of a limit is in the Explain tab.

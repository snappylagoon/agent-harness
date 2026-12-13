import { describe, expect, test } from "bun:test";

import { AiStopReason } from "@agent-harness/core/generation/index";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { summarize } from "@agent-harness/core/operations/Summarize";
import { turnSummary } from "@agent-harness/core/operations/TurnSummary";
import type { ScriptedGenerator as Generator } from "../agent/EngineSupport";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";

// Live (docs/specs/reports/LIVE_BEDROCK_CHECK.md): Sonnet 5.5 `summarize` ended with `invalid_output: ran out of output tokens (669)` in 3 of 7 calls.
const ADDRESS = "test:m";
const heard = (id: string, text: string) => aiMessageFromText(AiRole.ASSISTANT, text, { id });
const cut = answer('{"summary": "Goal: finish the migra', { stop: AiStopReason.MaxTokens });
const whole = answer(JSON.stringify({ summary: "Goal: finish the migration.", left_out: "" }));
const caps = (generator: Generator): unknown[] =>
  generator.requests.map((request) => request.max_completion_tokens ?? undefined);

describe("a summary that stops on the output limit", () => {
  test("is retried once with the cap doubled, and the whole answer is used", async () => {
    const generator = new ScriptedGenerator(cut, whole);
    const result = await summarize(ADDRESS, [heard("a", "hello")], { client: generator });
    expect(isAiCallError(result)).toBe(false);
    if (!isAiCallError(result)) {
      expect(result.text).toBe("Goal: finish the migration.");
    }
    const [first, second] = caps(generator);
    expect(first).toBeGreaterThan(512);
    expect(second).toBe(Number(first) * 2);
  });

  test("is an error after the second stop on the limit, never stored", async () => {
    const generator = new ScriptedGenerator(cut, cut);
    const result = await summarize(ADDRESS, [heard("a", "hello")], { client: generator });
    expect(isAiCallError(result) && result.code).toBe("invalid_output");
    expect(generator.calls).toBe(2);
  });

  test("a turn summary follows the same rule", async () => {
    const once = new ScriptedGenerator(cut, answer(JSON.stringify({ summary: "A short record." })));
    expect(isAiCallError(await turnSummary(ADDRESS, [heard("a", "hello")], { client: once }))).toBe(false);
    expect(once.calls).toBe(2);
    const twice = new ScriptedGenerator(cut, cut);
    expect(isAiCallError(await turnSummary(ADDRESS, [heard("a", "hello")], { client: twice }))).toBe(true);
    expect(twice.calls).toBe(2);
  });

  test("the raised cap never passes the model's maximum (8,000 here)", async () => {
    const generator = new ScriptedGenerator(cut, whole);
    await summarize(ADDRESS, [heard("a", "hello")], { client: generator, settings: { maxOutputTokens: 6_000 } });
    expect(caps(generator)).toEqual([6_000, 8_000]);
  });

  test("a cap already at the model's maximum is not retried", async () => {
    const generator = new ScriptedGenerator(cut, whole);
    const result = await summarize(ADDRESS, [heard("a", "hello")], { client: generator, settings: { maxOutputTokens: 8_000 } });
    expect(isAiCallError(result)).toBe(true);
    expect(generator.calls).toBe(1);
  });
});

describe("a summary a model escaped twice (live: Sonnet 5.5, a rule with backslash-quote sequences)", () => {
  const escaped = String.raw`Never use the word \"synergy\".`;
  const run = async (text: string): Promise<string> => {
    const reply = answer(JSON.stringify({ summary: text, left_out: "" }));
    const result = await summarize(ADDRESS, [heard("a", "hello")], { client: new ScriptedGenerator(reply) });
    return isAiCallError(result) ? "" : result.text;
  };

  test("loses the extra backslashes", async () => {
    expect(await run(escaped)).toBe('Never use the word "synergy".');
    const turn = answer(JSON.stringify({ summary: escaped }));
    const record = await turnSummary(ADDRESS, [heard("a", "hello")], { client: new ScriptedGenerator(turn) });
    expect(isAiCallError(record) ? "" : record.text).toBe('Never use the word "synergy".');
  });

  test("leaves a text with a bare quote as it is", async () => {
    const mixed = String.raw`say "hi" and \"there\"`;
    expect(await run(mixed)).toBe(mixed);
  });
});

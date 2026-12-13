import { describe, expect, test } from "bun:test";

import { isAiCallError } from "@agent-harness/core/generation/Result";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { factExtraction } from "@agent-harness/core/operations/Facts";
import { idOf } from "@agent-harness/core/operations/Inputs";
import { memoryRecall } from "@agent-harness/core/operations/Recall";
import { memoryResolve } from "@agent-harness/core/operations/Resolve";
import { summarize } from "@agent-harness/core/operations/Summarize";
import { ScriptedGenerator, answer, chatSaid, chatSystemText } from "../agent/EngineSupport";

// The live check (docs/specs/reports/LIVE_SEARCH_CHECK.md, 2): small models wrote `keep_messages` as the transcript line, not the bare id.

const say = (id: string, text: string): AiMessage => aiMessageFromText(AiRole.USER, text, { id });
const heard = (id: string, text: string): AiMessage => aiMessageFromText(AiRole.ASSISTANT, text, { id });
const reply = (keep: unknown[]): ReturnType<typeof answer> =>
  answer(JSON.stringify({ summary: "The tests in tests/auth/Refresh.test.ts fail.", left_out: "", keep_messages: keep }));

const session: AiMessage[] = [
  say("b1", "The test tests/auth/Refresh.test.ts is failing with a timeout"),
  heard("b2", "I will look at it."),
  say("b3", "Never touch src/auth/Session.ts"),
  heard("b4", "Understood."),
  say("b5", "Now run the whole suite"),
];
const run = async (...replies: ReturnType<typeof answer>[]) => {
  const generator = new ScriptedGenerator(...replies);
  return { generator, result: await summarize("test:m", session, { client: generator }) };
};

describe("an id the model names is read tolerantly", () => {
  test.each([
    ["b1", "b1"],
    ["[b1]", "b1"],
    ["[b1] user: The test tests/auth/Refresh.test.ts is failing ...", "b1"],
    ["b1:", "b1"],
    ["b1: the failing test", "b1"],
    [" [b1] ", "b1"],
    ["\"b1\"", "b1"],
    ["id b1", "b1"],
  ])("%s is %s", (entry, id) => {
    expect(idOf(entry, new Set(["b1", "b3"]))).toBe(id);
  });

  test("an entry that holds no known id is not an id", () => {
    expect(idOf("[zz9] user: hello", new Set(["b1"]))).toBeNull();
    expect(idOf("", new Set(["b1"]))).toBeNull();
  });
});

describe("every operation that names ids reads them the same way", () => {
  const spelled = "[f1] fact: Uses Postgres";
  const hear = (text: string) => answer(text);

  test("extraction, recall and resolution accept a transcript-style id with no correction call", async () => {
    const facts = new ScriptedGenerator(hear(JSON.stringify({ facts: [{ kind: "fact", text: "Uses Postgres", from_messages: ["[b1] user: x"], tags: [] }] })));
    const extracted = await factExtraction("test:m", [say("b1", "Uses Postgres")], { client: facts });
    const recall = new ScriptedGenerator(hear(JSON.stringify({ ids: [spelled] })));
    const recalled = await memoryRecall("test:m", "db?", [["f1", "fact", "Uses Postgres"]], { client: recall });
    const resolve = new ScriptedGenerator(hear(JSON.stringify({ same: [spelled], updates: [], contradicts: [] })));
    const resolved = await memoryResolve("test:m", "Uses Postgres.", [["f1", "fact", "Uses Postgres"]], { client: resolve });
    expect([facts.calls, recall.calls, resolve.calls]).toEqual([1, 1, 1]);
    expect(isAiCallError(extracted) ? [] : extracted.items[0]?.fromMessages).toEqual(["b1"]);
    expect(isAiCallError(recalled) ? [] : recalled.ids).toEqual(["f1"]);
    expect(isAiCallError(resolved) ? [] : resolved.same).toEqual(["f1"]);
  });
});

describe("summarize keeps a summary whose keep_messages are spelled as the transcript", () => {
  test("the bracket spelling of the report resolves with no correction call", async () => {
    const { generator, result } = await run(reply(["[b1] user: The test tests/auth/Refresh.test.ts is failing ...", "[b3]"]));
    expect(isAiCallError(result)).toBe(false);
    expect(generator.requests).toHaveLength(1);
    if (!isAiCallError(result)) {
      expect(result.keepMessages).toEqual(["b1", "b3", "b5"]);
      expect(result.droppedKeepIds).toEqual([]);
    }
  });

  test("the schema shown to the model lists keep_messages as required, and an answer without it still parses", async () => {
    const generator = new ScriptedGenerator(answer(JSON.stringify({ summary: "The tests fail.", left_out: "" })));
    const result = await summarize("test:m", session, { client: generator });
    expect(isAiCallError(result)).toBe(false);
    const told = chatSystemText(generator.requests[0]!);
    const shown = JSON.parse(told.slice(told.indexOf("{", told.indexOf("JSON schema")))) as { required: string[] };
    expect(shown.required).toContain("keep_messages");
  });

  test("the strict spelling still works", async () => {
    const { result } = await run(reply(["b1"]));
    expect(isAiCallError(result) ? [] : result.keepMessages).toEqual(["b1", "b5"]);
  });

  test("an id that is not a user message is corrected once, then dropped with a note, never failing the summary", async () => {
    const { generator, result } = await run(reply(["b2", "b1"]), reply(["[b2]", "[b1]"]));
    expect(generator.requests).toHaveLength(2);
    expect(isAiCallError(result)).toBe(false);
    if (!isAiCallError(result)) {
      expect(result.keepMessages).toEqual(["b1", "b5"]);
      expect(result.droppedKeepIds).toEqual(["[b2]"]);
    }
  });

  test("a repair that empties the list keeps the summary, with the latest message", async () => {
    const { result } = await run(reply(["[c9] user: nothing"]), reply([]));
    expect(isAiCallError(result)).toBe(false);
    if (!isAiCallError(result)) {
      expect(result.keepMessages).toEqual(["b5"]);
      expect(result.text).toContain("Refresh.test.ts");
    }
  });
});

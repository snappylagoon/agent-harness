import { describe, expect, test } from "bun:test";

import { isAiCallError } from "@agent-harness/core/generation/Result";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { normalStatement } from "@agent-harness/core/MemoryText";
import { factExtraction } from "@agent-harness/core/operations/Facts";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";

describe("normalStatement: the one key two facts are 'the same' by", () => {
  test.each([
    ["Uses Postgres.", "uses postgres."],
    ["  Uses \n  POSTGRES ", "uses postgres"],
    ["Prefers dark-mode", "prefers dark-mode"],
  ])("%j is %j", (statement, expected) => {
    expect(normalStatement(statement)).toBe(expected);
  });
});

test("the extractor drops a repeat of a known statement by the journal's own key, no more and no less", async () => {
  const items = ["USES  postgres", "Uses Postgres.", "Uses Postgres."].map((text) => ({ kind: "fact", text, from_messages: ["u1"], tags: [] }));
  const result = await factExtraction("test:m", [aiMessageFromText(AiRole.USER, "hi", { id: "u1" })], {
    client: new ScriptedGenerator(answer(JSON.stringify({ facts: items }))),
    known: ["uses postgres"],
  });
  if (isAiCallError(result)) throw new Error(result.message);
  expect(result.items.map((item) => item.text)).toEqual(["Uses Postgres."]);
});

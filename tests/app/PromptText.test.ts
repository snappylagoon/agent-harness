import { describe, expect, test } from "bun:test";

import { partTokenGuess, formatPrompt, promptStepOf, type PromptSnapshotView } from "@agent-harness/app/features/inspect/PromptText";
import type { InspectResult } from "@agent-harness/app/features/inspect/InspectPanel";

const step = (n: number, promptDigest: string | null) => ({ step: n, promptDigest });
const inspect = { turns: [{ id: "t1", steps: [step(1, "d1"), step(2, "d2")] }, { id: "t2", steps: [step(1, null)] }, { id: "t3", steps: [] }] } as unknown as InspectResult;

describe("promptStepOf", () => {
  test.each([
    ["a chosen turn gives its last step", "t1", { step: 2, digest: "d2" }],
    ["a step without a digest gives a null digest", "t2", { step: 1, digest: null }],
    ["no chosen turn means the newest turn, here without steps", null, null],
    ["an unknown turn means the newest turn", "gone", null],
    ["a turn without steps gives nothing", "t3", null],
  ])("%s", (_name, turnId, expected) => {
    expect(promptStepOf(inspect, turnId)).toEqual(expected);
  });
});

describe("partTokenGuess", () => {
  test.each([["", 0], ["abcd", 1], ["abcde", 2]])("%p is %p tokens", (text, tokens) => {
    expect(partTokenGuess(text)).toBe(tokens);
  });
});

describe("formatPrompt", () => {
  const snapshot = {
    digest: "d",
    systemParts: [{ kind: "system", name: "system", text: "First." }, { kind: "skill", name: "style", text: "Second." }],
    tools: [{ name: "a", description: "Does a.", parameters: { type: "object" } }, { name: "b", description: null, parameters: {} }],
    createdAt: "2026-12-22T00:00:00.000Z",
  } as unknown as PromptSnapshotView;

  test("the parts come in order under a header of kind and name, then the tools", () => {
    expect(formatPrompt(snapshot)).toBe(
      ["## system: system\n\nFirst.", "## skill: style\n\nSecond.", `## Tools\n\n### a\nDoes a.\n${JSON.stringify({ type: "object" }, null, 2)}\n\n### b\n{}`].join("\n\n"),
    );
  });
});

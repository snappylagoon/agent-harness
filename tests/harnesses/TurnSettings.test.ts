import { describe, expect, test } from "bun:test";

import { isAiCallError } from "@agent-harness/core";
import { ClaudeCodeHarness } from "@agent-harness/harnesses";
import { applyTurnSettings, isAppliedTurnSettings } from "../../packages/harnesses/src/TurnSettings";

describe("applyTurnSettings", () => {
  const base = { label: "X", model: "m", reportedModel: "m", efforts: { supportedEfforts: ["low", "high"] } };
  test.each([
    { values: {}, effort: null },
    { values: { reasoning: "high" }, effort: "high" },
    { values: { reasoning: "medium" }, effort: "high" },
  ])("reasoning $values gives effort $effort", ({ values, effort }) => {
    const applied = applyTurnSettings({ ...base, values });
    expect(isAppliedTurnSettings(applied) && [applied.model, applied.effort]).toEqual(["m", effort]);
  });

  test("a strict choice the model cannot take is an error", () => {
    expect(isAiCallError(applyTurnSettings({ ...base, values: { reasoning: "off" }, strictEffort: true }))).toBe(true);
  });
});

describe("Claude Code and a catalogue model", () => {
  test("a catalogue address is an error that says what to do, not the CLI default", async () => {
    const harness = new ClaudeCodeHarness({ cwd: "." });
    const result = await harness.textSettings("bedrock-eu:anthropic.claude-sonnet", {});
    expect(isAiCallError(result) && result.message).toContain("bedrock-eu:anthropic.claude-sonnet");
    expect(harness.options.model).toBeUndefined();
  });

  test("an empty model is the CLI's own default", async () => {
    const harness = new ClaudeCodeHarness({ cwd: "." });
    expect(isAiCallError(await harness.textSettings("", {}))).toBe(false);
    expect(harness.options.model).toBeUndefined();
  });
});

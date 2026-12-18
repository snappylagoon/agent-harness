import { describe, expect, test } from "bun:test";

import { turnSpinnerStatus } from "../../apps/agent-harness-app/src/features/chat/TurnCard";

describe("turnSpinnerStatus", () => {
  const empty = { parts: [], streaming: "", reasoning: "" };

  test.each([
    ["preparing on Codex", empty, "Codex", { label: "Waiting for Codex…", aria: "Waiting for Codex" }],
    ["preparing on Antigravity", empty, "Antigravity", { label: "Waiting for Antigravity…", aria: "Waiting for Antigravity" }],
    ["preparing on built-in harness (agha)", empty, null, { label: "Working…", aria: "Working" }],
    ["streaming text on Codex", { parts: [], streaming: "Hi", reasoning: "" }, "Codex", { label: "Working…", aria: "Working" }],
    ["streaming reasoning on Antigravity", { parts: [], streaming: "", reasoning: "Checking..." }, "Antigravity", { label: "Working…", aria: "Working" }],
    ["parts present on Codex", { parts: [{ kind: "tool" as const, callId: "c1" }], streaming: "", reasoning: "" }, "Codex", { label: "Working…", aria: "Working" }],
  ])("%s", (_label, view, harnessName, expected) => {
    expect(turnSpinnerStatus(view, harnessName)).toEqual(expected);
  });
});

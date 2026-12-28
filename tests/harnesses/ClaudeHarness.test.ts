import { describe, expect, test } from "bun:test";

import { ClaudeCodeBinding, ClaudeCodeHarness } from "@agent-harness/harnesses";

describe("Claude Code on the person's own login", () => {
  test.each([
    { chosen: "sonnet", reasoning: "high", model: "sonnet", effort: "high" },
    { chosen: "bedrock-eu:anthropic.claude-sonnet", reasoning: undefined, model: undefined, effort: undefined },
  ])("the session's $chosen gives the CLI model $model", async ({ chosen, reasoning, model, effort }) => {
    const harness = new ClaudeCodeHarness({ cwd: "." }, new ClaudeCodeBinding());
    await harness.textSettings(chosen, reasoning === undefined ? {} : { reasoning });
    expect([harness.options.model, harness.options.effort]).toEqual([model, effort]);
  });
});

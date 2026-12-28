import { expect, test } from "bun:test";

import { newSessionTurn } from "@agent-harness/sessions/records/index";
import { runtimeTransition } from "../../packages/sessions/src/RuntimeContext";

test.each([
  { resolved: true, separators: 0 },
  { resolved: undefined, separators: 1 },
])("a model report with resolved=$resolved draws $separators change lines", ({ resolved, separators }) => {
  const turn = newSessionTurn({ sessionId: "s", originTimelineId: "t", depth: 0, model: "sonnet" });
  const out = runtimeTransition(turn, { kind: "settings", model: "claude-sonnet-5-6", ...(resolved ? { resolved } : {}) }, "cli", 0);
  expect(out?.state.model).toBe("claude-sonnet-5-6");
  expect(out?.separator === undefined ? 0 : 1).toBe(separators);
});

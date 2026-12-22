import { describe, expect, test } from "bun:test";

import { agoText, childListText } from "../../packages/sessions/src/RunningChildren";
import { AgentSessionState } from "../../packages/sessions/src/AgentSessionState";

const now = new Date("2026-12-22T12:00:00Z");
const at = (seconds: number): Date => new Date(now.getTime() - seconds * 1000);

describe("agoText", () => {
  test.each([
    [null, "start time unknown"],
    [at(5), "started just now"],
    [at(26 * 60), "started 26m ago"],
    [at(3 * 3600), "started 3h ago"],
    [at(2 * 86400), "started 2d ago"],
    [at(-30), "started just now"],
  ])("%p reads %p", (from, text) => {
    expect(agoText(from, now)).toBe(text);
  });
});

describe("childListText", () => {
  test("a count, then one line a sub-agent, with the job when there is one", () => {
    const text = childListText(
      [
        { sessionId: "s1", agent: "general-purpose", state: AgentSessionState.Working, startedAt: at(26 * 60), jobId: "j_1" },
        { sessionId: "s2", agent: "reviewer", state: AgentSessionState.Working, startedAt: at(13 * 60), jobId: null },
      ],
      now,
    );
    expect(text).toBe(
      ["Sub-agents (2):", "  s1  ·  general-purpose  ·  working  ·  started 26m ago  ·  job j_1", "  s2  ·  reviewer  ·  working  ·  started 13m ago"].join("\n"),
    );
  });

  test("none running says so", () => {
    expect(childListText([], now)).toBe("Sub-agents (0): none is running.");
  });
});

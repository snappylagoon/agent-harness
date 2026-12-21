import { describe, expect, test } from "bun:test";

import { ProbeVerdict, featureVerdict, probeReasoning, reasoningVerdict } from "@agent-harness/core/bindings/anthropic/Probe";
import type { ProbeAnswer, ProbeFetch } from "@agent-harness/core/bindings/anthropic/Probe";

const answer = (status: number, blocks: readonly string[] = []): ProbeAnswer => ({ status, blocks, error: status >= 400 ? "x" : null });

describe("model capability probe verdicts", () => {
  test.each([
    ["a thinking block comes back", answer(200, ["thinking", "text"]), ProbeVerdict.Supported],
    ["a redacted thinking block comes back", answer(200, ["redacted_thinking", "text"]), ProbeVerdict.Supported],
    ["thinking is accepted but nothing is returned", answer(200, ["text"]), ProbeVerdict.Ignored],
    ["the gateway refuses the request", answer(400), ProbeVerdict.Rejected],
    ["the model is not found", answer(404), ProbeVerdict.Unknown],
    ["the gateway fails", answer(500), ProbeVerdict.Unknown],
    ["the call never reached the gateway", answer(0), ProbeVerdict.Unknown],
  ])("reasoning: %s", (_name, given, expected) => {
    expect(reasoningVerdict(given)).toBe(expected);
  });

  test.each([
    [answer(200, ["text"]), ProbeVerdict.Supported],
    [answer(422), ProbeVerdict.Rejected],
    [answer(500), ProbeVerdict.Unknown],
  ])("a feature call answered %o is %s", (given, expected) => {
    expect(featureVerdict(given)).toBe(expected);
  });

  test("the reasoning probe asks for thinking with a budget and reads the content blocks", async () => {
    let sent: Record<string, unknown> = {};
    const fetch: ProbeFetch = async (_url, init) => {
      sent = JSON.parse(init.body) as Record<string, unknown>;
      const body = JSON.stringify({ content: [{ type: "thinking" }, { type: "text" }] });
      return { status: 200, json: async () => JSON.parse(body), text: async () => body };
    };
    const result = await probeReasoning({ baseUrl: "https://gw.test/", headers: {}, fetch }, "m");
    expect(result.verdict).toBe(ProbeVerdict.Supported);
    expect(sent["thinking"]).toEqual({ type: "enabled", budget_tokens: 1024 });
    expect(sent["model"]).toBe("m");
  });
});

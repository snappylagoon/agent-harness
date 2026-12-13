import { describe, expect, test } from "bun:test";

import { SecretRedactor } from "@agent-harness/plugin-secrets";
import { scrubDeep } from "@agent-harness/sessions/secrets/Scrub";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { screenedLine } from "@agent-harness/sessions/services/SessionFeed";
import type { FeedLine } from "@agent-harness/sessions/Feed";

const KEY = "sk-live-abcdef123456";
const redactor = new SecretRedactor();
redactor.register("env:K", KEY);

describe("scrubDeep", () => {
  test("replaces the value in every string at any depth, and hands back the same object when there is nothing to replace", () => {
    const value = { a: `x ${KEY}`, b: [1, { c: KEY }, null], d: { e: "clean" } };
    expect(scrubDeep(value, redactor)).toEqual({ a: "x [secret:env:K]", b: [1, { c: "[secret:env:K]" }, null], d: { e: "clean" } });
    const clean = { a: "x", b: [1] };
    expect(scrubDeep(clean, redactor)).toBe(clean);
  });
});

describe("a feed line", () => {
  const line = (e: Record<string, unknown>): FeedLine => ({ v: 1, c: "commit", e });

  test("any text of it, not only a tool's output, loses the value when the env has a redactor; none, no change", () => {
    const delta = line({ kind: "model.delta", text: `the key ${KEY}` });
    expect(screenedLine(delta, null, redactor).e["text"]).toBe("the key [secret:env:K]");
    expect(screenedLine(delta, null)).toBe(delta);
  });

  test("a tool result goes through the host's screen first, then the redactor", () => {
    const result = line({ kind: "tool.result", call: { result: { output: `PII ${KEY}` }, error: null } });
    const out = screenedLine(result, (text) => text.replace("PII", "[pii]"), redactor);
    expect((out.e["call"] as { result: { output: string } }).result.output).toBe("[pii] [secret:env:K]");
  });
});

test("a session env made without the host has no store and no redactor", () => {
  const env = createSessionEnv({ uow: {} as never });
  expect([env.secrets, env.redactor]).toEqual([null, null]);
});

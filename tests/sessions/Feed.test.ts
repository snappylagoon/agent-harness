import { describe, expect, spyOn, test } from "bun:test";

import { WITHHELD, pause, screenedLine } from "@agent-harness/sessions/services/SessionFeed";

test("pause removes its abort listener when the wait ends", async () => {
  const controller = new AbortController();
  const added = spyOn(controller.signal, "addEventListener");
  const removed = spyOn(controller.signal, "removeEventListener");
  await pause(0.001, controller.signal);
  expect(added).toHaveBeenCalledTimes(1);
  expect(removed).toHaveBeenCalledTimes(1);
});

test("pause ends at once on abort", async () => {
  const controller = new AbortController();
  const waiting = pause(60, controller.signal);
  controller.abort();
  await waiting;
});

const hide = (text: string): string => text.replaceAll("alice@example.com", "[hidden]");
const toolResult = (output: string) => ({ v: 1, c: "commit", e: { kind: "tool.result", seq: 3, call: { name: "t", result: { output }, error: null } } });

describe("a tool result in the feed", () => {
  test("is shown through the screen", () => {
    expect(screenedLine(toolResult("mail alice@example.com"), hide).e["call"]).toMatchObject({ result: { output: "mail [hidden]" } });
  });

  test("is withheld when the screen throws", () => {
    const broken = (): string => {
      throw new Error("down");
    };
    expect(screenedLine(toolResult("secret"), broken).e["call"]).toMatchObject({ result: { output: WITHHELD } });
  });

  test("is shown as stored with no screen, and other lines never change", () => {
    const line = toolResult("mail alice@example.com");
    expect(screenedLine(line, null)).toBe(line);
    const other = { v: 1, c: "commit", e: { kind: "model.response", text: "alice@example.com" } };
    expect(screenedLine(other, hide)).toBe(other);
  });
});

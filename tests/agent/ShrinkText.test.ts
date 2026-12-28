import { describe, expect, test } from "bun:test";

import { cutText } from "@agent-harness/agent/engine/Shrink";

function notice(removed: number, total: number): string {
  return `\n\n[... ${removed} of ${total} characters cut here to fit the model's context window ...]\n\n`;
}

describe("cutText", () => {
  test.each([
    ["plain text keeps its head and tail", "0123456789", 6, `012${notice(4, 10)}789`],
    ["a head cut on the high half drops the whole emoji", "😀abcdefgh", 3, `${notice(8, 10)}gh`],
    ["a tail cut on the low half drops the whole emoji", "abcd😀efgh", 9, `abcd${notice(2, 10)}efgh`],
  ])("%s", (_name, text, cap, expected) => {
    const out = cutText(text, cap);
    expect(out).toBe(expected);
    expect(out.isWellFormed()).toBe(true);
  });

  test("the measured removed count matches the omission notice", () => {
    const measure = { removed: 0 };
    const out = cutText("0123456789abcdef", 8, measure);
    expect(out).toContain(`[... ${measure.removed} of 16 characters cut here to fit the model's context window ...]`);
    expect(measure.removed).toBe(8);
  });
});

import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CLAMP_LINES, ClampEvent, ClampState, MAX_EXPANDED_CHARS, cappedText, clampReducer, clampStateOf, overflowsLines, resetClamps, sendClamp } from "@agent-harness/app/lib/Clamp";

// "Show full message": the reducer, the line rule and the store (pure), and the sources of the places that used to scroll (happy-dom has no layout).

const LINE = 24;

describe("the line rule", () => {
  test.each([
    ["one line", LINE, false],
    ["14 lines", 14 * LINE, false],
    ["15 lines", 15 * LINE, false],
    ["15 lines and a pixel of rounding", 15 * LINE + 0.5, false],
    ["16 lines", 16 * LINE, true],
    ["100 lines", 100 * LINE, true],
    ["one long line wrapped to 20 lines", 20 * LINE, true],
    ["nothing", 0, false],
  ])("%s", (_name, contentHeight, expected) => {
    expect(overflowsLines({ contentHeight, lineHeight: LINE })).toBe(expected);
  });

  test("a box with no line height never overflows, and the limit is a parameter", () => {
    expect(overflowsLines({ contentHeight: 500, lineHeight: 0 })).toBe(false);
    expect(overflowsLines({ contentHeight: 5 * LINE, lineHeight: LINE, maxLines: 4 })).toBe(true);
    expect(CLAMP_LINES).toBe(15);
  });
});

describe("the reducer and the store", () => {
  beforeEach(resetClamps);
  test.each([
    [ClampState.Collapsed, ClampEvent.Expand, ClampState.Expanded],
    [ClampState.Collapsed, ClampEvent.Collapse, ClampState.Collapsed],
    [ClampState.Expanded, ClampEvent.Collapse, ClampState.Collapsed],
    [ClampState.Expanded, ClampEvent.Expand, ClampState.Expanded],
  ])("%s on %s gives %s", (state, event, next) => {
    expect(clampReducer(state, event)).toBe(next);
  });

  test("the choice is kept per message key", () => {
    sendClamp("a", ClampEvent.Expand);
    expect(clampStateOf("a")).toBe(ClampState.Expanded);
    expect(clampStateOf("b")).toBe(ClampState.Collapsed);
    sendClamp("a", ClampEvent.Collapse);
    expect(clampStateOf("a")).toBe(ClampState.Collapsed);
  });
});

describe("the cap on drawn text", () => {
  test.each([
    ["short", "abc", 0],
    ["exactly the cap", "x".repeat(MAX_EXPANDED_CHARS), 0],
    ["past the cap", "x".repeat(MAX_EXPANDED_CHARS + 7), 7],
  ])("%s", (_name, text, omitted) => {
    const result = cappedText(text);
    expect(result.omitted).toBe(omitted);
    expect(result.shown.length + result.omitted).toBe(text.length);
  });
});

describe("no scrollbar in a message", () => {
  const APP = ["agent", "harness", "app"].join("-");
  const chat = join(import.meta.dir, "..", "..", "apps", APP, "src", "features", "chat");
  test.each(["TurnMessages.tsx", "MessageBubble.tsx", "SubAgentRows.tsx"])("%s has no max-height or vertical scroll class", (name) => {
    const text = readFileSync(join(chat, name), "utf8");
    expect(text).not.toMatch(/overflow-y-auto|overflow-auto|\bmax-h-/);
  });
  test("the clamp itself cuts with overflow hidden", () => {
    const text = readFileSync(join(chat, "..", "..", "components", "ui", "clamped-content.tsx"), "utf8");
    expect(text).toContain("overflow-hidden");
    expect(text).not.toMatch(/overflow-y-auto|overflow-auto/);
  });
});

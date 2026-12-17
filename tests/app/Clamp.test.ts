import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CLAMP_LINES, ClampEvent, ClampState, EXPANDED_MAX_HEIGHT, MAX_EXPANDED_CHARS, boxTakesWheel, cappedText, clampReducer, clampStateOf, overflowsBox, overflowsLines, resetClamps, sendClamp } from "@agent-harness/app/lib/Clamp";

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

describe("the scroll box of an expanded message", () => {
  test.each([
    ["shorter than the box", 300, 512, false],
    ["as tall as the box", 512, 512, false],
    ["a pixel of rounding", 512.5, 512, false],
    ["taller", 900, 512, true],
    ["nothing", 0, 512, false],
    ["no box height", 900, 0, false],
  ])("%s", (_name, contentHeight, boxHeight, expected) => {
    expect(overflowsBox({ contentHeight, boxHeight })).toBe(expected);
  });

  test("the max height is one shared constant", () => {
    expect(EXPANDED_MAX_HEIGHT).toBe("32rem");
  });

  // 1000px of content in a 500px box
  test.each([
    ["down from the top", 100, 0, true],
    ["down in the middle", 100, 250, true],
    ["down at the end: chains to the chat", 100, 500, false],
    ["up from the end", -100, 500, true],
    ["up at the top: chains to the chat", -100, 0, false],
    ["no vertical movement", 0, 250, false],
  ])("a wheel %s: the box takes it = %p", (_name, deltaY, scrollTop, expected) => {
    expect(boxTakesWheel({ deltaY, scrollTop, clientHeight: 500, scrollHeight: 1000 })).toBe(expected);
  });

  test("a box that fits its content takes no wheel", () => {
    expect(boxTakesWheel({ deltaY: 100, scrollTop: 0, clientHeight: 500, scrollHeight: 500 })).toBe(false);
  });
});

describe("where a message scrolls", () => {
  const APP = ["agent", "harness", "app"].join("-");
  const chat = join(import.meta.dir, "..", "..", "apps", APP, "src", "features", "chat");
  test.each(["TurnMessages.tsx", "MessageBubble.tsx", "SubAgentRows.tsx"])("%s has no max-height or vertical scroll class: the scroll lives in ClampedContent", (name) => {
    const text = readFileSync(join(chat, name), "utf8");
    expect(text).not.toMatch(/overflow-y-auto|overflow-auto|\bmax-h-/);
  });
  test.each([
    ["TurnMessages.tsx", "ToolText", true],
    ["MessageBubble.tsx", "BlockBubble", true],
  ])("%s (%s) turns expandedScroll on; the person's bubble does not", (name, _what, on) => {
    const text = readFileSync(join(chat, name), "utf8");
    expect(/<ClampedContent[^>]*\bexpandedScroll\b/.test(text)).toBe(on);
    if (name === "TurnMessages.tsx") {
      const user = text.slice(text.indexOf(":user`}>") - 120, text.indexOf(":user`}>") + 10);
      expect(user).not.toContain("expandedScroll");
    }
  });
  const clamp = readFileSync(join(chat, "..", "..", "components", "ui", "clamped-content.tsx"), "utf8");
  test("the clamp cuts with overflow hidden and scrolls only through the shared max height", () => {
    expect(clamp).toContain("overflow-hidden");
    expect(clamp).toContain("EXPANDED_MAX_HEIGHT");
    expect(clamp).not.toMatch(/\bmax-h-|overflow-auto/);
  });
  test("the transcript scroller does not count a wheel the box takes as leaving the end", () => {
    const text = readFileSync(join(chat, "TranscriptScroller.tsx"), "utf8");
    expect(text).toContain("boxTakesWheel");
  });
});

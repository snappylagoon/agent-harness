import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// The apron (the feather above the composer) must belong to its chat pane. happy-dom has no layout, so this reads the sources: the real width in a split
// pane is a real-window check (not run).

const APP = ["agent", "harness", "app"].join("-");
const css = readFileSync(new URL(`../../apps/${APP}/src/screens/chat/chat-chrome.css`, import.meta.url), "utf8");
const dock = readFileSync(new URL(`../../apps/${APP}/src/features/chat/ComposerDock.tsx`, import.meta.url), "utf8");
const screen = readFileSync(new URL(`../../apps/${APP}/src/screens/chat/ChatScreen.tsx`, import.meta.url), "utf8");
const apron = css.slice(css.indexOf("composer-dock"));

describe("composer apron", () => {
  test("it spans its dock only: inline inset 0, no viewport units, no fixed position", () => {
    expect(apron).toContain("inset-inline: 0");
    expect(apron).not.toMatch(/\b\d+(\.\d+)?v[wh]\b|position:\s*fixed/);
  });

  test("it answers to the pane's width, not the window's", () => {
    expect(css).toContain("@container chat (");
    expect(css).not.toContain("@media (min-width");
  });

  test.each([
    ["the dock is absolute and full width in its column", dock, "absolute inset-x-0 bottom-0"],
    ["the column that holds it is relative", screen, "chat-transcript-column relative"],
    ["the chat panel is the size container", screen, "${CHAT_CONTAINER} relative"],
  ])("%s", (_name, source, needle) => {
    expect(source).toContain(needle);
  });
});

describe("composer apron geometry", () => {
  test("it hangs on the composer's own box and ends at its top edge, with no padding above the card", () => {
    expect(apron).toContain('[data-slot="composer-dock"] > div::before');
    expect(apron).toContain("bottom: 100%");
    expect(dock).not.toMatch(/bg-background[^"]*\bpt-\d/);
  });
});

describe("top apron", () => {
  test("it hangs on the transcript column's top edge with the composer's gutters, fading downward", () => {
    expect(css).toContain(".chat-transcript-column::before");
    expect(css).toContain("top: 0");
    expect(css).toContain("linear-gradient(to top, transparent, var(--background))");
  });
});

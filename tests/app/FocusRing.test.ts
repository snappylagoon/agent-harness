import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Focus rings: inputs draw the ring inside their border box; the chat history panel draws none. Class strings are read from the sources (happy-dom has no layout).

const APP = ["agent", "harness", "app"].join("-");
const UI = join(import.meta.dir, "..", "..", "apps", APP, "src", "components", "ui");
const source = (name: string): string => readFileSync(join(UI, `${name}.tsx`), "utf8");

describe("input focus ring is inset", () => {
  test.each(["input", "textarea", "native-select", "select", "input-group"])("%s has ring-inset and no ring-offset", (name) => {
    const text = source(name);
    expect(text).toContain("ring-inset");
    expect(text).not.toContain("ring-offset");
  });
});

describe("chat history panel", () => {
  test("the viewport hides the outline and has no focus ring class", () => {
    const text = source("message-scroller");
    const viewport = text.slice(text.indexOf("function MessageScrollerViewport"), text.indexOf("function MessageScrollerContent"));
    expect(viewport).toContain("outline-none");
    expect(viewport).not.toMatch(/focus(-visible|-within)?:(ring|outline)/);
  });
});

describe("raw inputs", () => {
  const sidebar = readFileSync(join(UI, "..", "..", "features", "sidebar", "SidebarFrame.tsx"), "utf8");
  test("the sidebar search draws its ring inside", () => {
    expect(sidebar).toContain("focus-visible:ring-inset");
    expect(sidebar).not.toContain("ring-offset");
  });
  test("a base rule draws the outline of a plain text field inside", () => {
    const css = readFileSync(join(UI, "..", "..", "index.css"), "utf8");
    expect(css).toMatch(/textarea:focus-visible\s*\{\s*outline-offset: -2px/);
  });
});

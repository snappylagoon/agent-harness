// DomRegister installs happy-dom: it must be evaluated before Base UI (under ScrollPages) loads.
import "./DomRegister";

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

import { PAGE_SIZE, ScrollPages } from "@agent-harness/app/features/settings/ScrollPages";

// The first page of a collection is what is drawn before any scrolling (the next pages are added by the scroll handler, which needs a layout: see ScreensUi).

const items = Array.from({ length: PAGE_SIZE * 2 + 5 }, (_, index) => index);

describe("ScrollPages", () => {
  test("draws one page of a long list and says how many there are", () => {
    const html = renderToStaticMarkup(<ScrollPages items={items} resetKey="">{(visible) => <span>{visible.length}</span>}</ScrollPages>);
    expect(html).toContain(`<span>${PAGE_SIZE}</span>`);
    expect(html).toContain(`data-total="${items.length}"`);
  });

  test("draws a short list whole", () => {
    const html = renderToStaticMarkup(<ScrollPages items={[1, 2, 3]} resetKey="">{(visible) => <span>{visible.length}</span>}</ScrollPages>);
    expect(html).toContain("<span>3</span>");
  });
});

// The box fills the card: its own classes, the settings panel that is a flex column, and the rule that makes every element between them one too. The measured
// geometry (box bottom against the card's inner bottom, per page, view and window height) is `bun scripts/SettingsScrollGeometry.ts` (docs/APP.md).

describe("the scroll box fills the settings card", () => {
  const src = (path: string): string => readFileSync(new URL(`../../apps/agent-harness-app/src/${path}`, import.meta.url), "utf8");
  const box = renderToStaticMarkup(<ScrollPages items={[1]} resetKey="">{() => null}</ScrollPages>);

  test.each([["flex-1"], ["min-h-48"], ["overflow-y-auto"]])("the box has %s", (name) => {
    expect(box).toContain(name);
  });

  test("the box has no height cap tied to the window", () => {
    expect(box).not.toMatch(/max-h-|vh/);
  });

  test.each([
    ["the panel is a flex column that can shrink", "features/settings/ManagementPage.tsx", /settings-body flex min-h-0 flex-1 flex-col overflow-auto/],
    ["the page wrapper is marked", "features/settings/ManagementPage.tsx", /settings-page/],
    ["the panel stops scrolling when it holds a box", "layout/shell-surfaces.css", /\.settings-body:has\(\[data-slot="scroll-pages"\]\)\s*\{\s*overflow: hidden/],
    ["every ancestor of a box is a shrinkable flex column", "layout/shell-surfaces.css", /:has\(\[data-slot="scroll-pages"\]\)\s*\{\s*display: flex;\s*flex: 1 1 auto;\s*flex-direction: column;\s*min-height: 0/],
  ])("%s", (_name, path, pattern) => {
    expect(src(path)).toMatch(pattern);
  });

  // every page that lists draws its items in the box (the rows are the page's own: a table in list view, a grid or cards in grid view)
  test.each(["screens/settings/SkillsTab.tsx", "features/settings/PromptLibraryTab.tsx", "features/settings/AgentsTab.tsx", "features/settings/McpServers.tsx", "features/settings/ToolsTab.tsx", "features/settings/PluginsTab.tsx", "features/settings/FoldersTab.tsx", "features/settings/ProjectsTab.tsx"])("%s lists in the box", (path) => {
    expect(src(path)).toContain("<ScrollPages");
  });
});

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { REVEAL_CELL, REVEAL_ROW } from "@agent-harness/app/features/sidebar/RowReveal";

// The reveal classes shared by the project selector's Settings button and the session rows' More options button. happy-dom cannot lay out,
// so the rules are asserted as text; the real geometry is checked in a browser.

describe("reveal classes", () => {
  test.each<[string, string, string]>([
    ["row: content column shrinks to the button column", REVEAL_ROW, "data-[reveal=true]:grid-cols-[minmax(0,1fr)_var(--chrome-control-height)]"],
    ["row: closed column is 0px", REVEAL_ROW, "grid-cols-[minmax(0,1fr)_0px]"],
    ["row: animated", REVEAL_ROW, "transition-[grid-template-columns] duration-150 ease-out"],
    ["row: no animation under reduced motion", REVEAL_ROW, "motion-reduce:transition-none"],
    ["row: no hover, button column always open", REVEAL_ROW, "[@media(hover:none)]:grid-cols-[minmax(0,1fr)_var(--chrome-control-height)]"],
    ["cell: hidden until revealed", REVEAL_CELL, "opacity-0"],
    ["cell: fades in", REVEAL_CELL, "data-[reveal=true]:opacity-100"],
    ["cell: no animation under reduced motion", REVEAL_CELL, "motion-reduce:transition-none"],
    ["cell: no hover, always visible", REVEAL_CELL, "[@media(hover:none)]:opacity-100"],
  ])("%s", (_name, classes, rule) => {
    expect(classes.split(" ")).toContain(rule.split(" ")[0]!);
    expect(classes).toContain(rule);
  });
});

describe("session row surface", () => {
  const APP = ["agent", "harness", "app"].join("-");
  const source = readFileSync(new URL(`../../apps/${APP}/src/features/sidebar/SessionList.tsx`, import.meta.url), "utf8");

  test("the hover surface is the container, not the link", () => {
    expect(source).toMatch(/const ROW = "[^"]*"/);
    expect(source.match(/const ROW = "([^"]*)"/)![1]).not.toContain("bg-sidebar-accent");
    expect(source).toMatch(/const SESSION_ROW = [^\n]*hover:bg-sidebar-accent/);
  });
});

describe("sidebar and main gutters", () => {
  const APP = ["agent", "harness", "app"].join("-");
  const read = (path: string): string => readFileSync(new URL(`../../apps/${APP}/src/${path}`, import.meta.url), "utf8");

  test.each<[string, string, RegExp]>([
    ["session list has no side padding of its own", "features/sidebar/SessionList.tsx", /flex flex-col gap-2 pb-2"/],
    ["routed surface keeps the 3px side margin", "layout/shell-surfaces.css", /\.routed-surface \{\s*margin: 8px 3px;/],
    ["right sidebar header gutter", "features/surfaces/RightSidebar.tsx", /border-b px-0.75"/],
    ["right sidebar body gutter", "features/surfaces/RightSidebar.tsx", /overflow-auto px-0.75 py-3"/],
  ])("%s", (_name, path, pattern) => {
    expect(read(path)).toMatch(pattern);
  });
});

describe("resize handle lines", () => {
  const APP = ["agent", "harness", "app"].join("-");
  test.each<[string, string]>([
    ["left sidebar rail", "components/ui/sidebar.tsx"],
    ["shell rail", "layout/ShellNavigation.tsx"],
    ["right sidebar", "features/surfaces/RightSidebar.tsx"],
  ])("%s: the 2px line is centred on the handle's middle, not started at it", (_name, path) => {
    const source = readFileSync(new URL(`../../apps/${APP}/src/${path}`, import.meta.url), "utf8");
    expect(source).toMatch(/after:(start|left)-1\/2 after:w-\[2px\] after:-translate-x-1\/2/);
  });
});

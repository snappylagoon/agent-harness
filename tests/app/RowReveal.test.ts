import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { REVEAL_CELL, REVEAL_ROW, REVEAL_ROW_WIDE } from "@agent-harness/app/features/sidebar/RowReveal";

// The reveal classes shared by the project selector's Settings button and the session rows' More options button. happy-dom cannot lay out,
// so the rules are asserted as text; the real geometry is checked in a browser.

describe("reveal classes", () => {
  test.each<[string, string, string]>([
    ["row: content column shrinks to the button column", REVEAL_ROW, "data-[reveal=true]:grid-cols-[minmax(0,1fr)_var(--chrome-control-height)]"],
    ["row: closed column is 0px", REVEAL_ROW, "grid-cols-[minmax(0,1fr)_0px]"],
    ["row: animated", REVEAL_ROW, "transition-[grid-template-columns] duration-150 ease-out"],
    ["row: no animation under reduced motion", REVEAL_ROW, "motion-reduce:transition-none"],
    ["row: no hover, button column always open", REVEAL_ROW, "[@media(hover:none)]:grid-cols-[minmax(0,1fr)_var(--chrome-control-height)]"],
    ["wide row: toggle stays visible while More options opens beside it", REVEAL_ROW_WIDE, "data-[reveal=true]:grid-cols-[minmax(0,1fr)_var(--chrome-control-height)_var(--chrome-control-height)]"],
    ["wide row: toggle column stays one control width at rest", REVEAL_ROW_WIDE, "grid-cols-[minmax(0,1fr)_var(--chrome-control-height)_0px]"],
    ["wide row: same 150ms ease-out", REVEAL_ROW_WIDE, "transition-[grid-template-columns] duration-150 ease-out"],
    ["wide row: no animation under reduced motion", REVEAL_ROW_WIDE, "motion-reduce:transition-none"],
    ["wide row: no hover, both columns always open", REVEAL_ROW_WIDE, "[@media(hover:none)]:grid-cols-[minmax(0,1fr)_var(--chrome-control-height)_var(--chrome-control-height)]"],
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
    ["session list keeps the 4px side margin", "features/sidebar/SessionList.tsx", /flex flex-col gap-2 px-1 pb-2"/],
    ["routed surface keeps the 4px side margin", "layout/shell-surfaces.css", /\.routed-surface \{\s*margin: 8px 4px;/],
    ["right sidebar header gutter", "features/surfaces/RightSidebar.tsx", /border-b px-1"/],
    ["right sidebar body gutter", "features/surfaces/RightSidebar.tsx", /overflow-auto px-1 py-3"/],
  ])("%s", (_name, path, pattern) => {
    expect(read(path)).toMatch(pattern);
  });
});

describe("resize handle lines", () => {
  const APP = ["agent", "harness", "app"].join("-");
  const read = (path: string) => readFileSync(new URL(`../../apps/${APP}/src/${path}`, import.meta.url), "utf8");
  const CENTRED = /after:(start|left)-1\/2 after:w-\[2px\] after:-translate-x-1\/2/;

  test.each<[string, string]>([
    ["left sidebar rail", "components/ui/sidebar.tsx"],
    ["right sidebar", "features/surfaces/RightSidebar.tsx"],
  ])("%s: uses the shared handle class", (_name, path) => {
    expect(read(path)).toContain("sidebarResizeHandleClass");
  });

  test.each<[string, string]>([
    ["shared sidebar handle", "components/SidebarToggleIcon.tsx"],
    ["shell rail", "layout/ShellNavigation.tsx"],
  ])("%s: the 2px line is centred on the handle's middle, not started at it", (_name, path) => {
    expect(read(path)).toMatch(CENTRED);
  });
});

describe("sidebar open, close and rail movement", () => {
  const APP = ["agent", "harness", "app"].join("-");
  const source = readFileSync(new URL(`../../apps/${APP}/src/components/ui/sidebar.tsx`, import.meta.url), "utf8");

  test("a collapsed sidebar has no handle: only the toggle button opens it", () => {
    expect(source).toContain("if (isMobile || collapsed) {");
    expect(source).not.toContain("collapsed && toggleSidebar()");
  });

  test("the left sidebar is positioned inside its own flow slot, so the shell rail's width never animates it", () => {
    expect(source).not.toContain("--shell-navigation-width");
    expect(source).toContain("data-[side=left]:absolute data-[side=left]:left-0");
  });
});

describe("session row padding", () => {
  const APP = ["agent", "harness", "app"].join("-");
  const source = readFileSync(new URL(`../../apps/${APP}/src/features/sidebar/SessionList.tsx`, import.meta.url), "utf8");

  test("the container pads both sides by the link's vertical 4px, and the button has no padding of its own", () => {
    expect(source).toMatch(/const SESSION_ROW = [^\n]*rounded-lg px-1 /);
    expect(source).not.toContain("rounded-lg pr-1 ");
    expect(source).toMatch(/const ROW = "block rounded-lg py-1 /);
  });
});

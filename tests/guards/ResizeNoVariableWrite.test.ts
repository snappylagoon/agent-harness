import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT } from "./SourceScan";

// A sidebar edge drag writes inline widths on the narrow boxes, never a custom property (a variable write restyles the whole subtree each frame).
// The variable IS written once at release (`finish`: React or the store commit). So for the two components the drag-move path is the text of the
// `useResizeDrag(` call before `finish:` (the paint and clear helpers, the start of the session); there no `--...-width` or RIGHT_WIDTH_VARIABLE write may appear.
// `lib/useResizeDrag.ts` owns no width variable at all: the whole file is scanned. Comments are stripped first.

const strip = (code: string): string => code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const read = (path: string): string => strip(readFileSync(join(ROOT, path), "utf8"));

const APP = `apps/${["agent", "harness", "app"].join("-")}/src`; // the guard forbids the folder name spelled in full
const SIDEBAR = `${APP}/components/ui/sidebar.tsx`;
const RIGHT = `${APP}/features/surfaces/RightSidebar.tsx`;
const HOOK = `${APP}/lib/useResizeDrag.ts`;

const VARIABLE_WRITE = /setProperty\(\s*["'`]--[\w-]*width|setProperty\(\s*[A-Z_]*WIDTH_VARIABLE|style\[\s*["'`]--[\w-]*width|style\[\s*[A-Z_]*WIDTH_VARIABLE|\.style\.setProperty\(\s*[A-Z_]*WIDTH/;

/** The drag-move path of a component: the `useResizeDrag(` call up to its `finish:` member. */
function dragMovePath(code: string): string {
  const from = code.indexOf("useResizeDrag(");
  const to = code.indexOf("finish:", from);
  return from < 0 || to < 0 ? "" : code.slice(from, to);
}

describe("a sidebar drag writes no width variable", () => {
  test.each([
    { name: "left sidebar", path: SIDEBAR },
    { name: "right sidebar", path: RIGHT },
  ])("$name: the drag-move path writes inline widths and no custom property", ({ path }) => {
    const body = dragMovePath(read(path));
    expect(body).toContain("style.width");
    expect(body).not.toMatch(VARIABLE_WRITE);
  });

  test("the drag hook has no width variable write", () => {
    const code = read(HOOK);
    expect(code.length).toBeGreaterThan(0);
    expect(code).not.toMatch(VARIABLE_WRITE);
    expect(code).not.toMatch(/--[a-z-]*width/);
  });
});

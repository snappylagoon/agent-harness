import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT } from "./SourceScan";


const strip = (code: string): string => code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const read = (path: string): string => strip(readFileSync(join(ROOT, path), "utf8"));

const APP = `apps/${["agent", "harness", "app"].join("-")}/src`;
const SIDEBAR = `${APP}/components/ui/sidebar.tsx`;
const RIGHT = `${APP}/features/surfaces/RightSidebar.tsx`;
const HOOK = `${APP}/lib/useResizeDrag.ts`;

const VARIABLE_WRITE = /setProperty\(\s*["'`]--[\w-]*width|setProperty\(\s*[A-Z_]*WIDTH_VARIABLE|style\[\s*["'`]--[\w-]*width|style\[\s*[A-Z_]*WIDTH_VARIABLE|\.style\.setProperty\(\s*[A-Z_]*WIDTH/;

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

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { DOCK_THEME, DOCKVIEW_OPTIONS, rendererOf, sharedEdgesOf } from "@agent-harness/app/features/layout/DockviewAdapter";
import type { DockTree } from "@agent-harness/app/features/layout/Layout";
import { Axis, PaneKind } from "@agent-harness/app/features/layout/Constants";


const APPS = join(import.meta.dir, "..", "..", "apps");
const SRC = join(APPS, readdirSync(APPS).find((name) => readdirSync(join(APPS, name)).includes("src") && readdirSync(join(APPS, name, "src")).includes("features"))!, "src");
const read = (file: string): string => readFileSync(join(SRC, file), "utf8");
const dockCss = read("features/layout/dock-theme.css");
const tabCss = read("components/ui/tab-look.css");
const surfaceCss = read("layout/shell-surfaces.css");
const appCss = read("index.css");
const tokenCss = read("theme/tokens.css");

const declarations = (css: string): [string, string][] =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((match) => [match[1]!, match[2]!.trim()]);
const LITERAL_COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|hwb)\(|(?<![-\w])(?:white|black|red|green|blue|gray|grey|dodgerblue)(?![-\w])/i;
const colourVariable = (name: string): boolean => /color|background|border/.test(name) && !/size|radius|width|transition|delay|duration/.test(name);

describe("dock theme", () => {
  test("tab drops use the library's insertion line instead of a half-tab fill", () => {
    expect(DOCK_THEME.dndTabIndicator).toBe("line");
    expect(DOCKVIEW_OPTIONS.dndStrategy).toBe("pointer");
  });
  test("the library is given our theme class, not its default one", () => {
    expect(DOCK_THEME.className).toBe("dock-theme");
    expect(DOCK_THEME.name).not.toMatch(/abyss|dark|light/i);
    expect(dockCss).toContain(`.${DOCK_THEME.className} {`);
  });

  const variables = declarations(dockCss).filter(([name]) => name.startsWith("--dv-"));
  test.each(variables.filter(([name]) => colourVariable(name)))("%s is a token or transparent, never a literal colour", (_name, value) => {
    expect(value).not.toMatch(LITERAL_COLOUR);
    expect(value === "transparent" || value.includes("var(--")).toBe(true);
  });

  test("the tab look and the sidebars' share one set of token colours", () => {
    for (const [, value] of declarations(tabCss)) {
      expect(value).not.toMatch(LITERAL_COLOUR);
    }
    expect(tabCss.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(LITERAL_COLOUR);
    expect(appCss).toContain("tab-look.css");
  });

  const group = (id: string): DockTree => ({ type: "group", id, tabs: [id], active: id });
  const split = (direction: Axis, ...children: DockTree[]): DockTree =>
    ({ type: "split", direction, sizes: children.map(() => 1 / children.length), children });

  test.each([
    { name: "one pane", tree: group("one"), expected: { one: "" } },
    { name: "side by side", tree: split(Axis.Row, group("one"), group("two")), expected: { one: "right", two: "left" } },
    { name: "stacked", tree: split(Axis.Column, group("one"), group("two")), expected: { one: "bottom", two: "top" } },
    {
      name: "mixed layout",
      tree: split(Axis.Row, group("one"), split(Axis.Column, group("two"), group("three"))),
      expected: { one: "right", two: "left bottom", three: "left top" },
    },
  ])("pane borders follow the layout in $name", ({ tree, expected }) => {
    expect(Object.fromEntries(sharedEdgesOf(tree))).toEqual(expected);
  });

  test("split dividers stay transparent at rest and reveal the sash on hover", () => {
    for (const side of ["left", "right", "top", "bottom"]) {
      expect(surfaceCss).toContain(`[data-shared-edges~="${side}"] {
  border-${side}-color: transparent;`);
    }
    expect(tabCss).toMatch(/\.dv-sash::after\s*\{[^}]*background: transparent;/);
    expect(tabCss).toContain(".dv-sash:hover::after");
    expect(tabCss).toContain("background: var(--ring);");
    expect(tabCss).toContain("width: 3px;");
    expect(tabCss).toContain("height: 3px;");
    expect(tabCss).toContain("transition: background-color 120ms;");
  });

  test("the library's popover level is set, or the overflow list of the tab strip paints under the strip and is invisible", () => {
    expect(declarations(dockCss).find(([name]) => name === "--dv-overlay-z-index")?.[1]).toMatch(/^\d+$/);
  });

  test("the tokens exist for both themes", () => {
    expect(appCss).toContain('@import "./theme/tokens.css"');
    for (const token of ["--background", "--foreground", "--card", "--muted", "--muted-foreground", "--accent", "--border", "--ring", "--primary"]) {
      expect(tokenCss.match(new RegExp(`^\\s*${token}:`, "gm"))?.length).toBeGreaterThanOrEqual(2);
    }
  });

  test("only the Tasks board unmounts while hidden", () => {
    expect(DOCKVIEW_OPTIONS.defaultRenderer).toBe("always");
    expect(Object.values(PaneKind).filter((kind) => rendererOf(kind) !== "always")).toEqual([PaneKind.Tasks]);
  });
});

describe("the tab strip geometry is one set of rules for every scope", () => {
  const rules = dockCss.replace(/\/\*[\s\S]*?\*\//g, "");
  test("every part of the strip is one chrome row high and centred, from the tokens", () => {
    expect(rules).toMatch(/\.dv-tabs-and-actions-container \{\s*height: var\(--chrome-height\);\s*align-items: center;/);
    expect(rules).toMatch(/\.dv-left-actions-container, \.dv-right-actions-container[^{]*\{[^}]*height: var\(--chrome-height\);[^}]*align-items: center;/);
    expect(rules).not.toMatch(/\.dv-(?:tabs-and-actions|tabs|left-actions|right-actions)[\w-]*[^{]*\{[^}]*height: \d+px/);
  });
});

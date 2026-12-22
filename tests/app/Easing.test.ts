import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { easingCss, settleSeconds, springAt, springLinear } from "../../scripts/GenerateEasing";

const APP = ["agent", "harness", "app"].join("-");
const read = (path: string): string => readFileSync(new URL(`../../apps/${APP}/src/${path}`, import.meta.url), "utf8");

describe("easing tokens", () => {
  test("easing.css is the generator's output (run: bun scripts/GenerateEasing.ts)", () => {
    expect(read("theme/easing.css")).toBe(easingCss());
  });

  test("28 curves and 10 springs", () => {
    const css = read("theme/easing.css");
    expect(css.match(/--ease-[a-z-]+:/g)).toHaveLength(28);
    expect(css.match(/--spring-[a-z]+:/g)).toHaveLength(10);
  });

  test.each<[string, { stiffness: number; damping: number; mass: number }]>([
    ["snap", { stiffness: 320, damping: 20, mass: 0.4 }],
    ["bouyant (overdamped)", { stiffness: 900, damping: 80, mass: 10 }],
    ["boingoingoing (very bouncy)", { stiffness: 1000, damping: 1.5, mass: 0.1 }],
  ])("spring %s starts at 0, settles at 1", (_name, spring) => {
    expect(springAt(spring, 0)).toBeCloseTo(0, 6);
    expect(springAt(spring, settleSeconds(spring) + 0.5)).toBeCloseTo(1, 2);
    const { linear } = springLinear(spring);
    expect(linear.startsWith("linear(0, ")).toBe(true);
    expect(linear.endsWith(", 1)")).toBe(true);
  });
});

describe("sidebar and rail motion", () => {
  test("closing is shorter than opening", () => {
    const tokens = read("theme/tokens.css");
    const ms = (name: string): number => Number(new RegExp(`--sidebar-${name}-duration: (\\d+)ms`).exec(tokens)![1]);
    expect(ms("close")).toBeLessThan(ms("open"));
  });

  test.each<[string, string]>([
    ["the sidebar", "components/ui/sidebar.tsx"],
    ["the shell rail", "layout/ShellNavigation.tsx"],
  ])("%s uses the open and the close timing", (_name, path) => {
    const source = read(path);
    expect(source).toContain("duration-(--sidebar-open-duration) ease-(--sidebar-open-ease)");
    expect(source).toContain("duration-(--sidebar-close-duration)");
    expect(source).toContain("ease-(--sidebar-close-ease)");
  });

  test("a rail drag is not eased", () => {
    expect(read("layout/ShellNavigation.tsx")).toContain("data-resizing:transition-none");
  });
});

describe("live resize of the content beside the sidebar", () => {
  test("the dock follows its element in the observer's own callback, not one frame later", () => {
    expect(read("features/layout/DockviewAdapter.ts")).toContain("disableAutoResizing: true");
    const sync = read("features/layout/SyncResize.ts");
    expect(sync).toContain("new ResizeObserver(");
    expect(sync).toContain("api.layout(width, height)");
    expect(sync).toContain("updateAllPositions");
    expect(read("features/layout/DockviewView.tsx")).toContain("followSize(rootRef.current, event.api)");
  });

  test("a cancelled sidebar drag goes back to its starting width", () => {
    expect(read("components/ui/sidebar.tsx")).toMatch(/cancel: \(\) => \{\s+clear\(\)\s+rail\.setAttribute\("aria-valuenow", String\(start\)\)/);
  });
});

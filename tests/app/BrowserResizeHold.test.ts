import { afterEach, describe, expect, test } from "bun:test";

import type { BrowserAdapter, BrowserCommand } from "@/features/browser/Contract";
import { mutationsMatter, styleChangeMatters } from "@/features/browser/Geometry";
import { registerBrowserSurface } from "@/features/browser/Surface";
import { beginResizeHold, resetResizeHoldForTests } from "@agent-harness/app/lib/ResizeHold";

afterEach(resetResizeHoldForTests);

describe("native browser during a panel drag", () => {
  test("one hide at the start, no geometry while it lasts, one settle and one show after the end", async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const savedRaf = g["requestAnimationFrame"];
    const frames: (() => void)[] = [];
    g["requestAnimationFrame"] = (fn: () => void) => frames.push(fn);
    try {
      const commands: BrowserCommand[] = [];
      const adapter: BrowserAdapter = { subscribe: () => () => undefined, async command(command) { commands.push(command); } };
      const geometry = () => commands.filter((command) => command.kind === "geometry");
      const surface = registerBrowserSurface(adapter, { scopeKey: "s", paneId: "hold", instanceId: "hold" });
      const bounds = { x: 0, y: 40, width: 400, height: 300, scale: 1, visible: true };
      surface.measure(bounds);
      let settled = 0;
      surface.onSettle(() => { settled++; surface.measure({ ...bounds, width: 350 }); });
      const before = geometry().length;
      const end = beginResizeHold();
      await Promise.resolve();
      expect(geometry().length).toBe(before + 1);
      expect(geometry().at(-1)).toMatchObject({ geometry: { visible: false } });
      expect(settled).toBe(0);
      end();
      expect(settled).toBe(0);
      frames.shift()?.();
      expect(settled).toBe(1);
      expect(geometry().at(-1)).toMatchObject({ geometry: { visible: true, width: 350 } });
      expect(geometry().length).toBe(before + 3);
      surface.close();
    } finally {
      g["requestAnimationFrame"] = savedRaf;
    }
  });
});

describe("styleChangeMatters", () => {
  const table: readonly [string, string | null, string | null, boolean][] = [
    ["sidebar width variable only", "--sidebar-width: 300px", "--sidebar-width: 310px", false],
    ["width only", "width: 300px;", "width: 320px;", false],
    ["width and variable together", "width: 1px; --right-sidebar-width: 2px", "width: 2px; --right-sidebar-width: 3px", false],
    ["no change", "display: flex", "display: flex", false],
    ["display changes", "display: flex", "display: none", true],
    ["display changes next to a width", "width: 1px; display: flex", "width: 2px; display: none", true],
    ["a property is added", null, "transform: translateX(3px)", true],
    ["a width is added", null, "width: 3px", false],
  ];
  test.each(table)("%s", (_name, before, after, matters) => {
    expect(styleChangeMatters(before, after)).toBe(matters);
  });

  test("a class mutation always matters; a width-only style mutation does not", () => {
    const target = { getAttribute: () => "width: 2px" } as unknown as Element;
    expect(mutationsMatter([{ attributeName: "style", oldValue: "width: 1px", target }])).toBe(false);
    expect(mutationsMatter([{ attributeName: "class", oldValue: "a", target }])).toBe(true);
  });
});

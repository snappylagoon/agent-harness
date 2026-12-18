import { describe, expect, test } from "bun:test";

import { centerOffset, revealActiveTab } from "@agent-harness/app/features/layout/TabReveal";
import "./Dom";

describe("centerOffset", () => {
  // viewport 300 wide, content 1000 wide; a tab 100 wide
  const cases: ReadonlyArray<readonly [string, number, number]> = [
    ["a tab in the middle is centred", 450, 350],
    ["a tab near the start cannot go below 0", 20, 0],
    ["a tab near the end cannot pass the last scroll position", 900, 700],
    ["the first tab stays at 0", 0, 0],
  ];
  test.each(cases)("%s", (_name, tabStart, expected) => {
    expect(centerOffset({ viewport: 300, content: 1000, tabStart, tabSize: 100 })).toBe(expected);
  });
  test("a list that does not scroll stays at 0", () => {
    expect(centerOffset({ viewport: 300, content: 250, tabStart: 120, tabSize: 100 })).toBe(0);
  });
});

/** A strip whose layout is stubbed: happy-dom has none. */
function strip(options: { readonly width: number; readonly viewport: number; readonly content: number; readonly tabLeft: number; readonly tabWidth: number; readonly scrollLeft?: number }) {
  const root = document.createElement("div");
  root.className = "dv-tabs-and-actions-container";
  const list = document.createElement("div");
  list.className = "dv-tabs-container";
  const tab = document.createElement("div");
  tab.className = "dv-tab dv-active-tab";
  list.appendChild(tab);
  root.appendChild(list);
  const define = (element: Element, name: string, value: number) => Object.defineProperty(element, name, { value, configurable: true });
  define(root, "clientWidth", options.width);
  define(list, "clientWidth", options.viewport);
  define(list, "scrollWidth", options.content);
  list.scrollLeft = options.scrollLeft ?? 0;
  list.getBoundingClientRect = () => ({ left: 0, width: options.viewport }) as DOMRect;
  tab.getBoundingClientRect = () => ({ left: options.tabLeft - (options.scrollLeft ?? 0), width: options.tabWidth }) as DOMRect;
  const calls: Array<{ left: number; behavior: string }> = [];
  list.scrollTo = ((arg: ScrollToOptions) => void calls.push({ left: arg.left ?? 0, behavior: String(arg.behavior) })) as typeof list.scrollTo;
  return { root, calls };
}

describe("revealActiveTab", () => {
  test("a hidden active tab is centred", () => {
    const { root, calls } = strip({ width: 600, viewport: 300, content: 1000, tabLeft: 450, tabWidth: 100 });
    expect(revealActiveTab(root, true)).toBe("centered");
    expect(calls).toEqual([{ left: 350, behavior: "smooth" }]);
  });
  test("the first layout does not animate", () => {
    const { root, calls } = strip({ width: 600, viewport: 300, content: 1000, tabLeft: 450, tabWidth: 100 });
    revealActiveTab(root, false);
    expect(calls[0]?.behavior).toBe("auto");
  });
  test("a strip with no width yet waits for its next resize", () => {
    const { root, calls } = strip({ width: 0, viewport: 0, content: 1000, tabLeft: 450, tabWidth: 100 });
    expect(revealActiveTab(root, true)).toBe("waiting");
    expect(calls).toEqual([]);
  });
  test("a list that does not scroll is left alone", () => {
    const { root, calls } = strip({ width: 600, viewport: 300, content: 300, tabLeft: 100, tabWidth: 100 });
    expect(revealActiveTab(root, true)).toBe("none");
    expect(calls).toEqual([]);
  });
  test("a tab that is already centred does not move", () => {
    const { root, calls } = strip({ width: 600, viewport: 300, content: 1000, tabLeft: 450, tabWidth: 100, scrollLeft: 350 });
    expect(revealActiveTab(root, true)).toBe("none");
    expect(calls).toEqual([]);
  });
});

describe("bindTabReveal", () => {
  test("a tab that becomes active is centred one frame later", async () => {
    const { bindTabReveal } = await import("@agent-harness/app/features/layout/TabReveal");
    const { root, calls } = strip({ width: 600, viewport: 300, content: 1000, tabLeft: 450, tabWidth: 100 });
    const dock = document.createElement("div");
    dock.appendChild(root);
    document.body.appendChild(dock);
    const stop = bindTabReveal(dock);
    await new Promise((done) => setTimeout(done, 60));
    calls.length = 0;
    const tab = root.querySelector(".dv-tab") as HTMLElement;
    tab.className = "dv-tab dv-inactive-tab";
    tab.className = "dv-tab dv-active-tab";
    await new Promise((done) => setTimeout(done, 60));
    stop();
    dock.remove();
    expect(calls.length).toBe(1);
    expect(calls[0]?.left).toBe(350);
  });
});

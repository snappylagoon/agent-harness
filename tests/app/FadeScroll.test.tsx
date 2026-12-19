import { afterEach, describe, expect, test } from "bun:test";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load.
import { cleanup, fireEvent, releaseDom, render, waitFor } from "./Dom";

import { FadeScroll } from "@agent-harness/app/components/ui/fade-scroll";
import { useFadeScroll } from "@agent-harness/app/lib/useFadeScroll";

// happy-dom has no layout: the scroll metrics are mocked per box. These assert the rule on the element (mask, data hooks, gutter), not the pixels.

releaseDom();
afterEach(() => cleanup());

type Layout = { scrollTop: number; clientHeight: number; scrollHeight: number };

function mounted(layout: Layout, props: Partial<Parameters<typeof FadeScroll>[0]> = {}): HTMLElement {
  const view = render(<FadeScroll data-testid="box" {...props}><p>rows</p></FadeScroll>);
  const box = view.getByTestId("box");
  for (const name of ["scrollTop", "clientHeight", "scrollHeight"] as const) {
    Object.defineProperty(box, name, { configurable: true, get: () => layout[name], set: (value: number) => { layout[name] = value; } });
  }
  fireEvent.scroll(box);
  return box;
}

describe("FadeScroll", () => {
  test("the scope receives the measured gutter even without overflow, and releases it on unmount", async () => {
    function MeasuredScroll() {
      const fade = useFadeScroll<HTMLDivElement>({ scope: "[data-scroll-scope]" });
      return <div data-testid="measured" ref={fade.ref} onScroll={fade.onScroll} />;
    }
    const ui = render(<div data-scroll-scope><MeasuredScroll /></div>);
    const box = ui.getByTestId("measured");
    const scope = box.parentElement!;
    Object.defineProperty(box, "offsetWidth", { configurable: true, value: 200 });
    Object.defineProperty(box, "clientWidth", { configurable: true, value: 190 });
    fireEvent.scroll(box);
    await waitFor(() => expect(scope.style.getPropertyValue("--scrollbar-gutter")).toBe("10px"));
    ui.rerender(<div data-scroll-scope />);
    expect(scope.style.getPropertyValue("--scrollbar-gutter")).toBe("");
  });
  test.each<[what: string, layout: Layout, top: boolean, bottom: boolean]>([
    ["at the top: no top feather", { scrollTop: 0, clientHeight: 400, scrollHeight: 1000 }, false, true],
    ["in the middle: both", { scrollTop: 300, clientHeight: 400, scrollHeight: 1000 }, true, true],
    ["at the end: no bottom feather", { scrollTop: 600, clientHeight: 400, scrollHeight: 1000 }, true, false],
    ["content fits: none", { scrollTop: 0, clientHeight: 400, scrollHeight: 400 }, false, false],
  ])("%s", async (_what, layout, top, bottom) => {
    const box = mounted(layout);
    await waitFor(() => expect(box.hasAttribute("data-fade-bottom")).toBe(bottom));
    expect(box.hasAttribute("data-fade-top")).toBe(top);
    const mask = box.style.maskImage;
    expect(mask.includes("calc(100% -")).toBe(bottom);
    expect(mask.includes("transparent, #000")).toBe(top);
  });

  test("the feather eases in on scroll: 10px from the top is a 10px top feather", async () => {
    const layout = { scrollTop: 0, clientHeight: 400, scrollHeight: 1000 };
    const box = mounted(layout);
    layout.scrollTop = 10;
    fireEvent.scroll(box);
    await waitFor(() => expect(box.style.maskImage).toContain("transparent, #000 10px"));
    layout.scrollTop = 600;
    fireEvent.scroll(box);
    await waitFor(() => expect(box.style.maskImage).not.toContain("calc(100%"));
  });

  test("it follows content that grows while the box stays at its end", async () => {
    const layout = { scrollTop: 600, clientHeight: 400, scrollHeight: 1000 };
    const box = mounted(layout);
    await waitFor(() => expect(box.hasAttribute("data-fade-bottom")).toBe(false));
    layout.scrollHeight = 1400;
    layout.scrollTop = 1000;
    fireEvent.scroll(box);
    await Promise.resolve();
    await waitFor(() => expect(box.hasAttribute("data-fade-top")).toBe(true));
    expect(box.hasAttribute("data-fade-bottom")).toBe(false);
  });

  test("the vertical box reserves the scrollbar room; a horizontal one does not", () => {
    expect(mounted({ scrollTop: 0, clientHeight: 400, scrollHeight: 400 }).style.scrollbarGutter).toBe("stable");
    cleanup();
    expect(mounted({ scrollTop: 0, clientHeight: 400, scrollHeight: 400 }, { axis: "x" }).style.scrollbarGutter).toBe("");
  });

  test("the caller's ref, style and scroll handler all work", () => {
    let node: HTMLDivElement | null = null;
    let scrolled = 0;
    const box = mounted({ scrollTop: 0, clientHeight: 400, scrollHeight: 400 }, { ref: (value: HTMLDivElement | null) => { node = value ?? node; }, style: { color: "red" }, onScroll: () => { scrolled += 1; }, className: "x" });
    expect(node).toBe(box);
    expect(box.style.color).toBe("red");
    expect(box.className).toBe("x");
    expect(scrolled).toBe(1);
  });

  test("disabled: no feather, no hooks", async () => {
    const box = mounted({ scrollTop: 300, clientHeight: 400, scrollHeight: 1000 }, { enabled: false });
    await Promise.resolve();
    expect(box.style.maskImage).toBe("");
    expect(box.hasAttribute("data-fade-top")).toBe(false);
  });
});

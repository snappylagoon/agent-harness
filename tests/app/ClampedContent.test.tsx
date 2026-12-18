import { afterEach, beforeEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, releaseDom, within } from "./Dom";
import { ClampedContent } from "@agent-harness/app/components/ui/clamped-content";
import type { ClampMeasure } from "@agent-harness/app/components/ui/clamped-content";
import { EXPANDED_MAX_HEIGHT, MAX_EXPANDED_CHARS, resetClamps } from "@agent-harness/app/lib/Clamp";

// happy-dom has no layout, so the read of the layout is injected: a box of `lines` lines of 20px, shown in a box of `boxHeight` px (the scroll box's height read).
releaseDom();
beforeEach(resetClamps);
afterEach(cleanup);

const lines = (count: number, boxHeight = 512): ClampMeasure => () => ({ contentHeight: count * 20, lineHeight: 20, boxHeight: Math.min(boxHeight, count * 20) });
const text = (count: number): string => Array.from({ length: count }, (_, i) => `line ${i}`).join("\n");

test("short content has no button", () => {
  const view = render(<ClampedContent messageKey="k" measure={lines(15)}>{text(15)}</ClampedContent>);
  expect(within(view.container).queryByRole("button")).toBeNull();
  expect(view.container.querySelector("[data-slot=clamped-body]")?.getAttribute("style") ?? "").toContain("max-height: 15lh");
});

test("long content shows Show full message, expands, and offers Show less", () => {
  const view = render(<ClampedContent messageKey="k" measure={lines(40)}>{text(40)}</ClampedContent>);
  const button = view.getByRole("button", { name: "Show full message" });
  expect(button.getAttribute("aria-expanded")).toBe("false");
  const body = view.container.querySelector("[data-slot=clamped-body]") as HTMLElement;
  expect(button.getAttribute("aria-controls")).toBe(body.id);
  expect(body.getAttribute("style")).toContain("mask-image");
  fireEvent.click(button);
  expect(view.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
  expect(body.getAttribute("style") ?? "").not.toContain("max-height");
  fireEvent.click(view.getByRole("button", { name: "Show less" }));
  expect(view.getByRole("button", { name: "Show full message" })).toBeDefined();
});

test("the choice survives a re-render and a new mount of the same message", () => {
  const view = render(<ClampedContent messageKey="same" measure={lines(40)}>{text(40)}</ClampedContent>);
  fireEvent.click(view.getByRole("button", { name: "Show full message" }));
  view.rerender(<ClampedContent messageKey="same" measure={lines(41)}>{text(41)}</ClampedContent>);
  expect(view.getByRole("button", { name: "Show less" })).toBeDefined();
  view.unmount();
  const again = render(<ClampedContent messageKey="same" measure={lines(41)}>{text(41)}</ClampedContent>);
  expect(again.getByRole("button", { name: "Show less" })).toBeDefined();
});

test("a message that grows past the limit gets the button when it does", () => {
  const view = render(<ClampedContent messageKey="grow" measure={lines(5)}>{text(5)}</ClampedContent>);
  expect(within(view.container).queryByRole("button")).toBeNull();
  view.rerender(<ClampedContent messageKey="grow" measure={lines(30)}>{text(30)}</ClampedContent>);
  expect(view.getByRole("button", { name: "Show full message" })).toBeDefined();
});

test("the cut text stays in the page, so it can be selected and copied in full", () => {
  const view = render(<ClampedContent messageKey="k" measure={lines(40)}>{text(40)}</ClampedContent>);
  expect(view.container.querySelector("[data-slot=clamped-body]")?.textContent).toBe(text(40));
});

test("a tool text past the cap draws the first part and says so when expanded", () => {
  const long = "x".repeat(MAX_EXPANDED_CHARS + 50);
  const view = render(<ClampedContent messageKey="big" as="pre" text={long} measure={lines(40)} />);
  expect(view.container.querySelector("[data-slot=clamped-body]")?.textContent?.length).toBe(MAX_EXPANDED_CHARS);
  expect(view.container.querySelector("[data-slot=clamped-note]")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Show full message" }));
  expect(view.container.querySelector("[data-slot=clamped-note]")?.textContent).toContain("Showing the first 100,000 of 100,050 characters");
});

test.each([
  ["the person's message is the default: the text is on the right", undefined, "end", "text-right"],
  ["an agent message or tool text puts the text on the left", "start", "start", "text-left"],
] as const)("%s", (_name, side, dataSide, className) => {
  const view = render(<ClampedContent messageKey="side" toggleSide={side} measure={lines(40)}>{text(40)}</ClampedContent>);
  const button = view.getByRole("button", { name: "Show full message" });
  expect(button.getAttribute("data-side")).toBe(dataSide);
  expect(button.className).toContain(className);
  expect(button.className).toContain("w-full");
  fireEvent.click(button);
  expect(view.getByRole("button", { name: "Show less" }).className).toContain(className);
});

// The expanded state: tool text and agent blocks scroll in a box of EXPANDED_MAX_HEIGHT, the person's bubble does not.
const expandedBody = (props: { readonly expandedScroll?: boolean; readonly count: number }) => {
  const view = render(<ClampedContent messageKey="exp" expandedScroll={props.expandedScroll} bleed="0.5rem" measure={lines(props.count)}>{text(props.count)}</ClampedContent>);
  fireEvent.click(view.getByRole("button", { name: "Show full message" }));
  return { view, body: view.container.querySelector("[data-slot=clamped-body]") as HTMLElement };
};

test.each([
  ["scrolling, taller than the max (40 lines of 20px = 800px)", true, 40, true, true],
  ["scrolling, shorter than the max but past 15 lines (20 lines = 400px)", true, 20, true, false],
  ["not scrolling, taller than the max", false, 40, false, false],
  ["not scrolling, shorter than the max", false, 20, false, false],
] as const)("expanded, %s", (_name, expandedScroll, count, boxStyled, scrolls) => {
  const { body } = expandedBody({ expandedScroll, count });
  const style = body.getAttribute("style") ?? "";
  expect(style.includes(`max-height: ${EXPANDED_MAX_HEIGHT}`)).toBe(boxStyled);
  expect(body.className.includes("overflow-y-auto")).toBe(boxStyled);
  expect(body.hasAttribute("data-scrolling")).toBe(boxStyled);
  expect(body.hasAttribute("data-scrolls")).toBe(scrolls);
  expect(style).not.toContain("mask-image: linear-gradient(to bottom, #000 calc(100% - 2lh)");
  if (!boxStyled) expect(style).not.toContain("max-height");
});

test("a scroll box keeps Show less under it and reaches the container's edge with its bleed", () => {
  const { view, body } = expandedBody({ expandedScroll: true, count: 40 });
  expect(body.style.paddingRight).toBe("0.5rem");
  expect((body.parentElement as HTMLElement).style.marginRight).toBe("calc(-1 * 0.5rem)");
  const button = view.getByRole("button", { name: "Show less" });
  expect(body.parentElement?.contains(button)).toBe(false);
  expect(body.parentElement?.nextElementSibling).toBe(button);
});

test("collapsing again returns to the 15-line cut with the mask and no scroll box", () => {
  const { view, body } = expandedBody({ expandedScroll: true, count: 40 });
  fireEvent.click(view.getByRole("button", { name: "Show less" }));
  expect(body.getAttribute("style")).toContain("max-height: 15lh");
  expect(body.getAttribute("style")).toContain("mask-image");
  expect(body.hasAttribute("data-scrolling")).toBe(false);
  expect(body.className).toContain("overflow-hidden");
});

test("a re-render with a new children element and the same text makes no new ResizeObserver", () => {
  const globals = globalThis as unknown as { ResizeObserver?: unknown };
  const previous = globals.ResizeObserver;
  let created = 0;
  globals.ResizeObserver = class {
    constructor() {
      created += 1;
    }
    observe(): void {}
    disconnect(): void {}
  };
  try {
    const measure = lines(5);
    const view = render(<ClampedContent messageKey="same-text" measure={measure}><span>{text(5)}</span></ClampedContent>);
    expect(created).toBe(1);
    view.rerender(<ClampedContent messageKey="same-text" measure={measure}><span>{text(5)}</span></ClampedContent>);
    expect(created).toBe(1);
  } finally {
    globals.ResizeObserver = previous;
  }
});

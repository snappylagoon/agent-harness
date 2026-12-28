import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, releaseDom, render, waitFor } from "./Dom";
import { act } from "react";
import { END_ANIMATION_MS, TranscriptScroller } from "@agent-harness/app/features/chat/TranscriptScroller";
import { MessageScrollerContent } from "@agent-harness/app/components/ui/message-scroller";

releaseDom();
afterEach(cleanup);

async function mounted(top = 400, height = 1000, deferSmooth = false, onEarlier?: () => Promise<boolean>) {
  const layout = { top, height };
  const content = (extra = false, firstTurnId = "initial") => <TranscriptScroller firstTurnId={firstTurnId} onEarlier={onEarlier} buttonStyle={{ bottom: 120 }}><MessageScrollerContent><p data-turn="initial" data-testid="messages">Messages {extra ? "and a streaming reply" : ""}</p></MessageScrollerContent></TranscriptScroller>;
  const view = render(content());
  const viewport = view.container.querySelector<HTMLElement>("[data-slot=message-scroller-viewport]")!;
  Object.defineProperties(viewport, {
    clientHeight: { configurable: true, get: () => 200 },
    scrollHeight: { configurable: true, get: () => layout.height },
    scrollTop: { configurable: true, get: () => layout.top, set: (value: number) => { layout.top = value; } },
  });
  viewport.getBoundingClientRect = () => ({ top: 0, bottom: 200, height: 200, left: 0, right: 400, width: 400, x: 0, y: 0, toJSON: () => ({}) });
  view.getByTestId("messages").getBoundingClientRect = () => ({ top: -layout.top, bottom: layout.height - layout.top, height: layout.height, left: 0, right: 400, width: 400, x: 0, y: -layout.top, toJSON: () => ({}) });
  const calls: ScrollToOptions[] = [];
  const finish = (top: number) => { layout.top = top; fireEvent.scroll(viewport); fireEvent(viewport, new Event("scrollend")); };
  viewport.scrollTo = (options?: ScrollToOptions | number) => {
    if (typeof options === "object") {
      calls.push(options);
      if (deferSmooth && options.behavior === "smooth") return;
    }
    layout.top = typeof options === "object" ? options.top ?? layout.top : options ?? layout.top;
    fireEvent.scroll(viewport);
    fireEvent(viewport, new Event("scrollend"));
  };
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
  fireEvent.wheel(viewport, { deltaY: -10 });
  layout.top = top;
  fireEvent.scroll(viewport);
  calls.length = 0;
  return { view, viewport, layout, content, calls, finish, start: view.container.querySelector<HTMLButtonElement>("[data-slot=message-scroller-button][data-direction=start]")!, end: view.getByRole("button", { name: "Scroll to end" }) };
}

test("one read per prepend preserves the old turn while streaming continues below", async () => {
  let reads = 0;
  const ui = await mounted(400, 1000, false, async () => { reads++; return true; });
  ui.finish(180);
  ui.finish(60);
  ui.finish(0);
  fireEvent.wheel(ui.viewport, { deltaY: -10 });
  ui.view.rerender(ui.content(true));
  const item = ui.view.getByTestId("messages");
  const rect = item.getBoundingClientRect();
  item.getBoundingClientRect = () => ({ ...rect, top: 500 - ui.layout.top });
  ui.layout.height += 650;
  ui.view.rerender(ui.content(true, "earlier"));
  expect(ui.layout.top).toBe(500);
  fireEvent.scroll(ui.viewport);
  expect(reads).toBe(1);
  ui.finish(40);
  expect(reads).toBe(2);
});

test("a failed page waits for a new crossing before retrying", async () => {
  let reads = 0;
  const ui = await mounted(400, 1000, false, async () => { reads++; return false; });
  ui.finish(70);
  await Promise.resolve();
  ui.finish(0);
  fireEvent.wheel(ui.viewport, { deltaY: -10 });
  expect(reads).toBe(1);
  ui.finish(150);
  ui.finish(0);
  expect(reads).toBe(2);
});

test("modal layout styles leave the transcript viewport's scrollable state alone", () => {
  const styles = readFileSync(new URL("../../apps/agent-harness-app/src/components/ui/modal.css", import.meta.url), "utf8");
  expect(styles).not.toMatch(/\[data-scrollable[\s=\]]/);
});

describe("transcript jump buttons", () => {
  test("a bottom jump remains smooth when loading content moves the end", async () => {
    const ui = await mounted(400, 1000, true);
    fireEvent.click(ui.end);
    await waitFor(() => expect(ui.calls).toEqual([{ top: 800, behavior: "smooth" }]));
    ui.layout.height = 1400;
    ui.view.rerender(ui.content(true));
    ui.finish(800);
    await waitFor(() => expect(ui.calls).toEqual([{ top: 800, behavior: "smooth" }, { top: 1200, behavior: "smooth" }]));
    ui.finish(1200);
    await waitFor(() => expect(ui.end.getAttribute("data-active")).toBe("false"));
  });

  test("a bottom jump that never arrives finishes at once", async () => {
    const ui = await mounted(400, 1000, true);
    fireEvent.click(ui.end);
    await waitFor(() => expect(ui.calls.at(-1)).toEqual({ top: 800, behavior: "instant" }), { timeout: END_ANIMATION_MS + 1000 });
  });

  test("user input cancels a bottom jump and stale scrollend cannot restart it", async () => {
    const ui = await mounted(400, 1000, true);
    fireEvent.click(ui.end);
    await waitFor(() => expect(ui.calls).toHaveLength(1));
    fireEvent.wheel(ui.viewport, { deltaY: -10 });
    await waitFor(() => expect(ui.calls.at(-1)?.behavior).toBe("instant"));
    const count = ui.calls.length;
    ui.finish(450);
    expect(ui.calls).toHaveLength(count);
  });
  test.each([
    { top: 0, height: 1000, start: false, end: true },
    { top: 400, height: 1000, start: true, end: true },
    { top: 791, height: 1000, start: true, end: true },
    { top: 792, height: 1000, start: false, end: false },
    { top: 800, height: 1000, start: false, end: false },
    { top: 0, height: 200, start: false, end: false },
  ])("at $top with content height $height, start=$start end=$end", async row => {
    const ui = await mounted(row.top, row.height);
    await waitFor(() => {
      expect(!ui.start.hidden && ui.start.getAttribute("data-active") === "true").toBe(row.start);
      expect(ui.end.getAttribute("data-active")).toBe(String(row.end));
    });
  });

  test("jumping to the top holds during growth, and the down button returns to the end", async () => {
    const ui = await mounted(400);
    await waitFor(() => expect(ui.start.getAttribute("data-active")).toBe("true"));
    fireEvent.click(ui.start);
    await waitFor(() => expect(ui.layout.top).toBe(0));
    await act(async () => {
      ui.layout.height = 1200;
      ui.view.rerender(ui.content(true));
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });
    expect(ui.layout.top).toBe(0);
    fireEvent.scroll(ui.viewport);
    await waitFor(() => expect(ui.end.getAttribute("data-active")).toBe("true"));
    fireEvent.click(ui.end);
    await waitFor(() => expect(ui.layout.top).toBe(1000));
    await waitFor(() => expect(ui.start.getAttribute("data-active")).toBe("false"));
    expect(ui.start.hidden).toBe(false);
    expect(ui.start.getAttribute("aria-hidden")).toBe("true");
  });
});

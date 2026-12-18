import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, releaseDom, render, waitFor } from "./Dom";
import { act } from "react";
import { TranscriptScroller } from "@agent-harness/app/features/chat/TranscriptScroller";
import { MessageScrollerContent } from "@agent-harness/app/components/ui/message-scroller";

releaseDom();
afterEach(cleanup);

// Only scroll metrics are simulated: these verify button behavior, not browser geometry.
async function mounted(top = 400, height = 1000) {
  const layout = { top, height };
  const content = (extra = false) => <TranscriptScroller buttonStyle={{ bottom: 120 }}><MessageScrollerContent><p data-testid="messages">Messages {extra ? "and a streaming reply" : ""}</p></MessageScrollerContent></TranscriptScroller>;
  const view = render(content());
  const viewport = view.container.querySelector<HTMLElement>("[data-slot=message-scroller-viewport]")!;
  Object.defineProperties(viewport, {
    clientHeight: { configurable: true, get: () => 200 },
    scrollHeight: { configurable: true, get: () => layout.height },
    scrollTop: { configurable: true, get: () => layout.top, set: (value: number) => { layout.top = value; } },
  });
  viewport.getBoundingClientRect = () => ({ top: 0, bottom: 200, height: 200, left: 0, right: 400, width: 400, x: 0, y: 0, toJSON: () => ({}) });
  view.getByTestId("messages").getBoundingClientRect = () => ({ top: -layout.top, bottom: layout.height - layout.top, height: layout.height, left: 0, right: 400, width: 400, x: 0, y: -layout.top, toJSON: () => ({}) });
  viewport.scrollTo = (options?: ScrollToOptions | number) => {
    layout.top = typeof options === "object" ? options.top ?? layout.top : options ?? layout.top;
    fireEvent.scroll(viewport);
  };
  // The chat intentionally mounts at the end. Settle that initial pin before simulating the reader's scroll position.
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
  fireEvent.wheel(viewport, { deltaY: -10 });
  layout.top = top;
  fireEvent.scroll(viewport);
  return { view, viewport, layout, content, start: view.container.querySelector<HTMLButtonElement>("[data-slot=message-scroller-button][data-direction=start]")!, end: view.getByRole("button", { name: "Scroll to end" }) };
}

describe("transcript jump buttons", () => {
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
    expect(ui.start.hidden).toBe(false); // Keep the node displayed so its upward exit transition can run.
    expect(ui.start.getAttribute("aria-hidden")).toBe("true");
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";

import { MessageScrollerContent } from "@agent-harness/app/components/ui/message-scroller";
import { TranscriptScroller } from "@agent-harness/app/features/chat/TranscriptScroller";
import { SETTLE_MAX_MS } from "@agent-harness/app/features/chat/OpenSettle";
import { cleanup, fireEvent, releaseDom, render } from "./Dom";

releaseDom();
afterEach(cleanup);

const view = (ready?: boolean, arrived = false) => <TranscriptScroller {...(ready === undefined ? {} : { ready })} arrived={arrived}><MessageScrollerContent><p>Messages</p></MessageScrollerContent></TranscriptScroller>;
const settling = (container: HTMLElement): string | null => container.querySelector("[data-slot=message-scroller-viewport]")!.getAttribute("data-settling");
const frames = async (count: number): Promise<void> => {
  for (let step = 0; step < count; step += 1) await act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); });
};

describe("the open gate of the transcript", () => {
  test("a scroller without `ready` is never hidden", async () => {
    const { container } = render(view());
    await frames(1);
    expect(settling(container)).toBeNull();
  });

  test("it shows the loading placeholder while loading, hides while positioning, then shows", async () => {
    const { container, rerender } = render(view(false));
    expect(settling(container)).toBeNull();
    rerender(view(true));
    await frames(0);
    expect(settling(container)).toBe("true");
    await frames(4);
    expect(settling(container)).toBeNull();
  });

  test("turns that arrive before the chat is ready are never drawn unsettled", async () => {
    const { container, rerender } = render(view(false));
    rerender(view(false, true));
    expect(settling(container)).toBe("true");
    await frames(4);
    expect(settling(container)).toBe("true");
    rerender(view(true, true));
    await frames(4);
    expect(settling(container)).toBeNull();
  });

  test("a wheel shows it at once", async () => {
    const { container, rerender } = render(view(false));
    rerender(view(true));
    await frames(0);
    expect(settling(container)).toBe("true");
    await act(async () => { fireEvent.wheel(container.querySelector("[data-slot=message-scroller-viewport]")!, { deltaY: 10 }); });
    expect(settling(container)).toBeNull();
  });

  test("it never stays hidden past the time limit", async () => {
    const { container, rerender } = render(view(false));
    rerender(view(true));
    await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, SETTLE_MAX_MS + 120)); });
    expect(settling(container)).toBeNull();
  });
});

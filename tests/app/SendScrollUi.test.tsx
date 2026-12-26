import { afterEach, expect, test } from "bun:test";
import { act } from "react";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { cleanup, fireEvent, releaseDom, render, waitFor } from "./Dom";

releaseDom();
afterEach(cleanup);

test.each([
  { name: "from history", fromEnd: false, reduced: false, behavior: "smooth" },
  { name: "from the end", fromEnd: true, reduced: false, behavior: "smooth" },
  { name: "under reduced motion", fromEnd: false, reduced: true, behavior: "instant" },
])("sending $name scrolls to the sent message: $behavior", async ({ fromEnd, reduced, behavior }) => {
  const media = window.matchMedia;
  const globalMedia = globalThis.matchMedia;
  const matchMedia = (query: string) => ({ ...media.call(window, query), matches: reduced && query.includes("reduced-motion"), addEventListener: () => undefined, removeEventListener: () => undefined }) as MediaQueryList;
  window.matchMedia = globalThis.matchMedia = matchMedia;
  const { client } = createDemoBackend({ validate: true });
  const { session } = await client.sessions.create({ title: "History" });
  const previous = await client.turns.start({ sessionId: session.id, message: "Earlier message" });
  for await (const _line of client.turns.follow({ sessionId: session.id, turnId: previous.turn!.id })) {
    // Let the earlier turn finish so the next send starts a new turn.
  }
  let release = (): void => undefined;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  let sending = false;
  const transcript = client.sessions.transcript;
  client.sessions.transcript = async (...args) => {
    if (sending) await hold;
    return transcript(...args);
  };
  const follow = client.turns.follow;
  client.turns.follow = (...args) => {
    const stream = follow(...args);
    if (!sending) return stream;
    return new Proxy(stream, {
      get(target, key, receiver) {
        return key === Symbol.asyncIterator ? async function* () {
          await hold;
          yield* target;
        } : Reflect.get(target, key, receiver);
      },
    });
  };
  window.location.hash = `#/sessions/${session.id}`;
  const ui = render(<App connection={{ mode: "demo", client, label: "Demo", dispose: () => client.close() }} />);
  const previousRow = () => ui.container.querySelector(`article[data-turn="${previous.turn!.id}"]`);
  try {
    await waitFor(() => expect(previousRow()).not.toBeNull());
    const viewport = ui.container.querySelector<HTMLElement>("[data-slot=message-scroller-viewport]")!;
    let top = 400;
    const calls: ScrollToOptions[] = [];
    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, get: () => 200 },
      scrollHeight: { configurable: true, get: () => ui.container.querySelectorAll("article[data-turn]").length > 1 ? 1400 : 1000 },
      scrollTop: { configurable: true, get: () => top, set: (value: number) => { top = value; } },
    });
    viewport.scrollTo = (options?: ScrollToOptions | number) => {
      if (typeof options !== "object") return;
      calls.push(options);
      if (options.behavior === "smooth") return;
      top = options.top ?? top;
      queueMicrotask(() => {
        fireEvent.scroll(viewport);
        fireEvent(viewport, new Event("scrollend"));
      });
    };
    await act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); });
    if (!fromEnd) {
      fireEvent.wheel(viewport, { deltaY: -120 });
      top = 400;
      fireEvent.scroll(viewport);
    } else { top = 800; fireEvent.scroll(viewport); }
    calls.length = 0;
    sending = true;
    const input = ui.getByRole("textbox", { name: "Message" });
    fireEvent.change(input, { target: { value: "Newest message" } });
    fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
    await ui.findByText("Newest message");
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    if (reduced) expect(calls[0]?.behavior).toBe(behavior);
    else expect(calls.map(call => call.behavior)).toEqual([behavior]);
  } finally {
    release();
    window.matchMedia = media;
    globalThis.matchMedia = globalMedia;
  }
});

import { afterEach, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { cleanup, fireEvent, render, releaseDom, setOnScreen, waitFor, within } from "./Dom";

// Regenerate drawn at once, in the DOM on the demo world: between the press and the server's answer the thread keeps its cards (the same DOM nodes),
// shows a pending card and never the skeleton; a refusal puts the old thread back.

releaseDom();
afterEach(() => {
  cleanup();
  setOnScreen(() => true);
});

const DELAY_MS = 300;

/** The demo client with `sessions.regenerate` slowed down, and made to refuse when `refuse` is set. */
function slowed(client: object, refuse: boolean): object {
  const wrap = (target: object, path: string): object =>
    new Proxy(target, {
      get(inner, key, receiver) {
        const value = Reflect.get(inner, key, receiver);
        const name = path === "" ? String(key) : `${path}.${String(key)}`;
        if (name === "sessions.regenerate") {
          return async (...args: unknown[]) => {
            await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
            if (refuse) throw Object.assign(new Error("a turn of this session is still running"), { code: "turn_in_flight" });
            return (value as (...a: unknown[]) => unknown).apply(inner, args);
          };
        }
        return typeof value === "function" ? value.bind(inner) : typeof value === "object" && value !== null ? wrap(value, name) : value;
      },
    });
  return wrap(client, "");
}

async function openThread(refuse: boolean) {
  const demo = createDemoBackend({ validate: true });
  const { session } = await demo.client.sessions.create({ title: "Thread" });
  for (const message of ["one", "two", "three"]) {
    const started = await demo.client.turns.start({ sessionId: session.id, message });
    for await (const line of demo.client.turns.follow({ sessionId: session.id, turnId: started.turn!.id })) void line;
  }
  const connection = { mode: "demo", client: slowed(demo.client, refuse), label: "regen", dispose: () => demo.client.close() } as unknown as Connection;
  setOnScreen(() => true);
  window.location.hash = `#/sessions/${session.id}`;
  const view = render(<App connection={connection} />);
  const articles = () => [...view.container.querySelectorAll<HTMLElement>("article[data-turn]")];
  await waitFor(() => expect(articles().length).toBe(3), { timeout: 15000 });
  const skeleton = () => view.container.querySelector("[aria-label='Loading the conversation']") !== null;
  return { view, articles, skeleton, demo, session };
}

test("regenerate keeps the thread mounted, shows a pending card, and confirms in place", async () => {
  const { view, articles, skeleton } = await openThread(false);
  const before = articles();
  const seen: string[] = [];
  const watcher = new window.MutationObserver(() => seen.push(`${articles().map((a) => a.dataset["turn"]).join(",")}${skeleton() ? " skeleton" : ""}`));
  watcher.observe(view.container, { childList: true, subtree: true });
  fireEvent.click(within(before[2]!).getByRole("button", { name: "Regenerate" }));
  // the same frame: the target card is replaced by the pending one, the cards before it are the very same nodes
  const during = articles();
  expect(during.length).toBe(3);
  expect(during[0] === before[0]).toBe(true);
  expect(during[1] === before[1]).toBe(true);
  expect(during[2]!.dataset["turn"]).toStartWith("pending:");
  expect(during[2]!.textContent).toContain("three");
  expect(skeleton()).toBe(false);
  // the server answers: the last card is the same node with the real turn
  await waitFor(() => expect(articles()[2]!.dataset["turn"]).not.toStartWith("pending:"), { timeout: 5000 });
  expect(articles()[2] === during[2]).toBe(true);
  expect(articles()[0] === before[0]).toBe(true);
  expect(articles()[1] === before[1]).toBe(true);
  // in no commit between the press and the end was a card missing or the skeleton shown
  expect(seen.filter((state) => state.split(" ")[0]!.split(",").length !== 3 || state.includes("skeleton"))).toEqual([]);
  watcher.disconnect();
});

test("a refusal puts the old thread back and says why", async () => {
  const { view, articles, skeleton } = await openThread(true);
  const before = articles();
  fireEvent.click(within(before[2]!).getByRole("button", { name: "Regenerate" }));
  expect(articles()[2]!.dataset["turn"]).toStartWith("pending:");
  await waitFor(() => expect(articles()[2]!.dataset["turn"]).not.toStartWith("pending:"), { timeout: 5000 });
  expect(articles().map((one) => one.dataset["turn"])).toEqual(before.map((one) => one.dataset["turn"]));
  expect(articles()[0] === before[0]).toBe(true);
  expect(articles()[1] === before[1]).toBe(true);
  expect(skeleton()).toBe(false);
  await waitFor(() => expect(view.container.ownerDocument.body.textContent).toContain("still running"), { timeout: 3000 });
});

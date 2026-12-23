import { afterEach, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { cleanup, fireEvent, render, releaseDom, setOnScreen, waitFor, within } from "./Dom";


releaseDom();
afterEach(() => {
  cleanup();
  setOnScreen(() => true);
});

const WAIT = { timeout: 15000 };

/** A session with two answered turns, then the second one made again: `message` edits it (one that says "approve" stays open). */
async function openVersions(message: string | null) {
  const demo = createDemoBackend({ validate: true });
  const { session } = await demo.client.sessions.create({ title: "Versions" });
  const sessionId = session.id;
  const drain = async (turnId: string) => {
    for await (const line of demo.client.turns.follow({ sessionId, turnId })) void line;
  };
  let turnId = "";
  for (const text of ["one", "two"]) {
    turnId = (await demo.client.turns.start({ sessionId, message: text })).turn!.id;
    await drain(turnId);
  }
  if (message === null) {
    await drain((await demo.client.sessions.regenerate({ sessionId, turnId })).turn.id);
  } else {
    await demo.client.sessions.editAndRegenerate({ sessionId, turnId, message });
  }
  setOnScreen(() => true);
  window.location.hash = `#/sessions/${sessionId}`;
  const connection = { mode: "demo", client: demo.client, label: "versions", dispose: () => demo.client.close() } as unknown as Connection;
  const view = render(<App connection={connection} />);
  const articles = () => [...view.container.querySelectorAll<HTMLElement>("article[data-turn]")];
  await waitFor(() => expect(view.container.querySelector("[data-versions]")).not.toBeNull(), WAIT);
  return { view, articles };
}

test("an older version can be regenerated", async () => {
  const { articles } = await openVersions(null);
  fireEvent.click(within(articles()[1]!).getByRole("button", { name: "Previous answer" }));
  await waitFor(() => within(articles()[1]!).getByRole("group", { name: "Answer, version 1 of 2" }), WAIT);
  fireEvent.click(within(articles()[1]!).getByRole("button", { name: "Regenerate" }));
  await waitFor(() => within(articles()[1]!).getByRole("group", { name: "Answer, version 3 of 3" }), WAIT);
});

test("a turn running in another version is not drawn in this one, and can be gone back to", async () => {
  const { view, articles } = await openVersions("please approve");
  await waitFor(() => expect(articles().map((one) => one.dataset["state"])).toContain("awaiting_approval"), WAIT);
  fireEvent.click(within(articles()[1]!).getByRole("button", { name: "Previous message" }));
  await waitFor(() => view.getByText("A reply is still running in another version."), WAIT);
  await waitFor(() => expect(articles().length).toBe(2), WAIT);
  expect(view.container.textContent).not.toContain("please approve");
  fireEvent.click(view.getByRole("button", { name: "Show it" }));
  await waitFor(() => expect(view.container.textContent).toContain("please approve"), WAIT);
  expect(articles().length).toBe(2);
});

test("the version cycle is a direct child of the actions, where the hover fade leaves it visible", async () => {
  const { view } = await openVersions(null);
  expect(view.container.querySelector("[data-versions]")!.parentElement!.dataset["slot"]).toBe("message-actions");
});

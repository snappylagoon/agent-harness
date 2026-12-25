import { afterEach, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetSessionFeeds } from "@agent-harness/app/features/chat/SessionFeeds";
import { until } from "./CountingClient";
import { cleanup, releaseDom, render, waitFor } from "./Dom";

releaseDom();
afterEach(() => {
  cleanup();
  resetSessionFeeds();
});

test("opening a waiting turn keeps the stored turn on screen while the feed has not caught up", async () => {
  const { client } = createDemoBackend({ validate: true });
  const { session } = await client.sessions.create({ title: "Waiting chat" });
  const { turn } = await client.turns.start({ sessionId: session.id, message: "please approve this" });
  await until(async () => (await client.turns.get({ sessionId: session.id, turnId: turn!.id })).turn.state === "awaiting_approval");

  let followed = false;
  const follow = client.turns.follow.bind(client.turns);
  client.turns.follow = (...args) => {
    const stream = follow(...args);
    followed = true;
    // A feed that never delivers: what is on screen is what was drawn before the replay.
    return new Proxy(stream, { get: (target, key, receiver) => (key === Symbol.asyncIterator ? async function* () { await new Promise(() => undefined); } : Reflect.get(target, key, receiver)) });
  };

  window.location.hash = `#/sessions/${session.id}`;
  const ui = render(<App connection={{ mode: "demo", client, label: "Demo", dispose: () => client.close() }} />);
  try {
    await waitFor(() => expect(followed).toBe(true), { timeout: 8000 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(ui.container.querySelector(`article[data-turn="${turn!.id}"]`)?.textContent).toContain("Waiting for approval: write_note");
  } finally {
    ui.unmount();
  }
}, 30000);

import { afterEach, expect, test } from "bun:test";
import { createElement } from "react";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetSessionFeeds } from "@agent-harness/app/features/chat/SessionFeeds";
import { useFollow } from "@agent-harness/app/features/chat/useFollow";
import { renderProbe } from "@agent-harness/app/lib/RenderProbe";
import { cleanup, releaseDom, render, setOnScreen, waitFor } from "./Dom";

// Streaming: the lines of a frame fold into one render, and a delta does not render the composer.

releaseDom();
afterEach(() => { cleanup(); resetSessionFeeds(); renderProbe.on = null; setOnScreen(() => true); });

const line = (seq: number, kind: string, extra: Record<string, unknown> = {}) => ({ e: { seq, kind, turnId: "t1", at: new Date(2026, 0, 1, 0, 0, seq).toISOString(), ...extra } });

test("60 feed lines of one burst make a few renders, and the text is the whole of them", async () => {
  const lines = [line(1, "turn.started"), ...Array.from({ length: 58 }, (_, index) => line(index + 2, "model.delta", { delta: { kind: "text", text: `w${index} ` } }))];
  const client = { turns: { follow: () => ({ async *[Symbol.asyncIterator]() { for (const one of lines) { await new Promise((tick) => setTimeout(tick, 2)); yield one; } await new Promise(() => undefined); }, close: async () => undefined }) } };
  let renders = 0;
  let latest: ReturnType<typeof useFollow> | null = null;
  const Probe = () => { renders += 1; latest = useFollow(client as never, "s1"); return null; };
  render(createElement(Probe));
  latest!.follow("t1", "hi");
  await waitFor(() => expect(latest!.live?.streaming).toContain("w57 "), { timeout: 3000 });
  expect(renders).toBeLessThanOrEqual(20);
  expect(latest!.live?.streaming.split(" ").length).toBe(59);
});

test("the composer is not rendered again for each delta of an answer", async () => {
  const demo = createDemoBackend({ validate: false });
  const { session } = await demo.client.sessions.create({ title: "Stream" });
  window.location.hash = `#/sessions/${session.id}`;
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "test", dispose: () => demo.client.close() } as unknown as Connection} />);
  await waitFor(() => view.getByRole("textbox", { name: "Message" }), { timeout: 20000 });
  await new Promise((done) => setTimeout(done, 800));
  let composer = 0;
  let lines = 0;
  renderProbe.on = (name) => { if (name === "composer-slot") composer += 1; };
  const feed = demo.client.turns.follow.bind(demo.client.turns);
  void feed;
  await demo.client.turns.start({ sessionId: session.id, message: "Please write a rather long answer so that it streams" });
  await waitFor(() => expect(document.querySelector("article[data-turn]")?.textContent ?? "").toContain("You said"), { timeout: 8000 });
  await new Promise((done) => setTimeout(done, 1200));
  lines = composer;
  // the demo answer streams in a handful of deltas, plus the state changes of a turn: the composer renders for those, not once per line
  expect(lines).toBeLessThanOrEqual(12);
}, 40000);

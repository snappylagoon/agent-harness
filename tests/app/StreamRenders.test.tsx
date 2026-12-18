import { afterEach, expect, test } from "bun:test";
import { createElement } from "react";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetSessionFeeds } from "@agent-harness/app/features/chat/SessionFeeds";
import { useFollow } from "@agent-harness/app/features/chat/useFollow";
import { FeedKind } from "@agent-harness/app/feed/Kinds";
import type { FeedLine } from "@agent-harness/app/feed/Reducer";
import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import { renderProbe } from "@agent-harness/app/lib/RenderProbe";
import { cleanup, releaseDom, render, setOnScreen, waitFor } from "./Dom";

// Streaming: the lines of a frame fold into one render, and a delta does not render the composer.

releaseDom();
afterEach(() => { cleanup(); resetSessionFeeds(); renderProbe.on = null; setOnScreen(() => true); });

const line = (seq: number, kind: string, extra: Record<string, unknown> = {}) => ({ e: { seq, kind, turnId: "t1", at: new Date(2026, 0, 1, 0, 0, seq).toISOString(), ...extra } });

function controlledFeed() {
  const queue: (FeedLine | Error)[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  return {
    push: (...items: (FeedLine | Error)[]) => { queue.push(...items); wake?.(); },
    stream: {
      async *[Symbol.asyncIterator]() {
        while (!closed) {
          if (queue.length === 0) await new Promise<void>((resolve) => { wake = resolve; });
          while (!closed && queue.length > 0) {
            const item = queue.shift()!;
            if (item instanceof Error) throw item;
            yield item;
          }
        }
      },
      close: async () => { closed = true; wake?.(); },
    },
  };
}

test.each(["streaming", "completed", "cancelled", "failed"] as const)("a hidden chat processes %s without token renders and catches up on reveal", async (result) => {
  const feed = controlledFeed();
  const client = { turns: { follow: () => feed.stream } };
  let renders = 0;
  let ended = 0;
  let failed = 0;
  let latest: ReturnType<typeof useFollow> | null = null;
  function Probe({ visible }: { visible: boolean }) { renders++; latest = useFollow(client as never, "s1", visible); return null; }
  const screen = render(<Probe visible />);
  latest!.follow("t1", "hi", () => { ended++; }, () => { failed++; });
  feed.push(line(1, FeedKind.turnStarted));
  await waitFor(() => expect(latest!.live?.lastSeq).toBe(1));
  screen.rerender(<Probe visible={false} />);
  const before = renders;
  feed.push(line(2, FeedKind.modelDelta, { delta: { kind: "text", text: "background answer" } }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(renders).toBe(before);
  if (result === "completed") feed.push(line(3, FeedKind.feedEnd));
  else if (result === "cancelled") feed.push(line(3, FeedKind.turnEnded, { state: TurnStage.Canceled }), line(4, FeedKind.feedEnd));
  else if (result === "failed") feed.push(new Error("disconnected"));
  if (result !== "streaming") await waitFor(() => expect(ended + failed).toBe(1));
  screen.rerender(<Probe visible />);
  await waitFor(() => {
    if (result === "streaming") expect(latest!.live?.streaming).toBe("background answer");
    else if (result === "completed") expect(latest!.live?.ended).toBe(true);
    else if (result === "cancelled") expect(latest!.live?.state).toBe(TurnStage.Canceled);
    else expect(latest!.error).toBe("disconnected");
  });
});

test("streaming a long history updates the live card without rebuilding transcript structure or rail", async () => {
  const demo = createDemoBackend({ validate: false });
  const { session } = await demo.client.sessions.create({ title: "Long stream" });
  await demo.client.turns.start({ sessionId: session.id, message: "hello" });
  await waitFor(async () => expect((await demo.client.sessions.transcript({ sessionId: session.id })).items[0]?.turn.state).toBe(TurnStage.FinalAnswer));
  const template = await demo.client.sessions.transcript({ sessionId: session.id });
  const original = template.items[0]!;
  const items = Array.from({ length: 300 }, (_, index) => ({ ...original, turn: { ...original.turn, id: index === 299 ? "t1" : `old-${index}`, depth: index + 1, state: index === 299 ? TurnStage.Running : TurnStage.FinalAnswer } }));
  const feed = controlledFeed();
  demo.client.sessions.transcript = async (args) => ({ ...template, items: items.filter((item) => item.turn.depth > Number(args.cursor ?? 0)), nextCursor: null });
  demo.client.turns.follow = (() => feed.stream) as unknown as typeof demo.client.turns.follow;
  window.location.hash = `#/sessions/${session.id}`;
  render(<App connection={{ mode: "demo", client: demo.client, label: "test", dispose: () => demo.client.close() } as unknown as Connection} />);
  await waitFor(() => expect(document.querySelector('article[data-turn="t1"]')).not.toBeNull(), { timeout: 15000 });
  feed.push(line(1, FeedKind.turnStarted), line(2, FeedKind.modelDelta, { delta: { kind: "text", text: "first-token" } }));
  await waitFor(() => expect(document.querySelector('article[data-turn="t1"]')?.textContent).toContain("first-token"));
  let structure = 0;
  renderProbe.on = (name) => { if (name === "transcript-structure" || name === "transcript-rail") structure++; };
  for (let seq = 3; seq <= 6; seq++) {
    feed.push(line(seq, FeedKind.modelDelta, { delta: { kind: "text", text: ` token-${seq}` } }));
    await waitFor(() => expect(document.querySelector('article[data-turn="t1"]')?.textContent).toContain(`token-${seq}`));
  }
  expect(structure).toBe(0);
}, 25000);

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

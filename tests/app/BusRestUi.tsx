import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { busTiming } from "@agent-harness/app/features/events/useBusInvalidation";

import { chat, press, type } from "./ComposerUi";
import { counting, sleep } from "./CountingClient";
import { cleanup, render, waitFor, waitUntilGone } from "./Dom";

// The desktop app on the bus: an open chat with sub-agents asks the host nothing while nothing happens (no poll left), and a turn feed that
// fails does not leave a finished turn drawn as running. Registered by `Ui.test.tsx`.

const POLLED = ["sessions.children", "sessions.delegates", "approvals.waiting", "turns.queue.list"];

export function busRestTests(): void {
  const saved = { ...busTiming };
  beforeEach(() => {
    window.location.hash = "";
    busTiming.debounceMs = 20;
  });
  afterEach(() => {
    Object.assign(busTiming, saved);
    cleanup();
  });

  describe("the bus instead of the polls", () => {
    test("a chat with sub-agents, at rest for many debounce periods, repeats no read the polls used to make", async () => {
      const demo = createDemoBackend({ validate: true });
      const { session } = await demo.client.sessions.create({ title: "Lead" });
      await demo.client.turns.start({ sessionId: session.id, message: "delegate a swarm" });
      await waitFor(async () => expect((await demo.client.sessions.children({ sessionId: session.id })).items.length).toBe(4));
      const counts = new Map<string, number>();
      const connection: Connection = { mode: "demo", client: counting(demo.client, counts), label: "Demo data (in memory)", dispose: () => demo.client.close() };
      window.location.hash = `#/sessions/${session.id}`;
      const view = render(<App connection={connection} />);
      await waitFor(() => view.getByRole("button", { name: /4 sub-agents/ }));
      await sleep(10 * busTiming.debounceMs); // the first look at everything has gone out
      const before = POLLED.map((name) => counts.get(name) ?? 0);
      expect(before.every((count) => count > 0)).toBe(true);
      await sleep(30 * busTiming.debounceMs);
      expect(POLLED.map((name) => counts.get(name) ?? 0)).toEqual(before);
    });
  });

  describe("a failed turn feed", () => {
    test("the finished turn is shown as finished, not as running", async () => {
      const demo = createDemoBackend({ validate: true });
      const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
      demo.faults.failFollowAfter(1);
      const ui = await chat(false, [], { connection });
      type(ui.box, "hello");
      press(ui.box, {});
      await waitUntilGone(() => ui.form.queryByRole("button", { name: "Stop" }), { timeout: 4000 });
      await waitFor(() => ui.form.getByRole("button", { name: "Send" }));
    });
  });
}

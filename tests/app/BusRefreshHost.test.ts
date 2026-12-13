import { afterAll, beforeAll, expect, test } from "bun:test";

import { createClient } from "@agent-harness/client-sdk/index";
import { keys } from "@agent-harness/app/client/Query";
import { startBusInvalidation } from "@agent-harness/app/features/events/useBusInvalidation";

import { ANN, cleanup, startServer } from "../api/Support";
import type { Running } from "../api/Support";
import { sleep, until } from "./CountingClient";

// The app's bus refresh on the REAL host over its real transport (HTTP and WebSocket): a session made by another client after the refresh started
// invalidates the sessions (the sidebar list follows it).

let running: Running;
beforeAll(async () => {
  running = await startServer();
}, 60_000);
afterAll(cleanup);

test("a session made through another client invalidates the sessions", async () => {
  const mine = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
  const other = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
  const calls: string[] = [];
  const stop = startBusInvalidation(mine, (list) => calls.push(JSON.stringify(list)));
  try {
    await until(() => calls.length === 1, "the first look");
    await sleep(500);
    await other.sessions.create({ title: "Dock late" });
    await until(() => calls.length >= 2 && calls.some((call, at) => at > 0 && call.includes(JSON.stringify(keys.sessions.all))), "the invalidation after the session was made");
  } finally {
    stop();
    mine.close();
    other.close();
  }
  void ANN;
}, 20_000);

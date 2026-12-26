import { afterEach, expect, test } from "bun:test";
import { createClient } from "@agent-harness/client-sdk/index";
import { HARNESS_PREFIX } from "@agent-harness/protocol";

import { ANN, TOKENS, call, cleanup, startServer } from "./Support";

afterEach(cleanup);

const annToken = (): string => {
  const found = Object.entries(TOKENS).find(([, row]) => row.caller.id === ANN.id && row.tenant === "default" && row.scopes.includes("*"));
  if (found === undefined) {
    throw new Error("no ann token in the test tokens");
  }
  return found[0];
};

test("sessions.list returns last_user_request_at on the wire and the SDK reads lastUserRequestAt", async () => {
  const running = await startServer();
  const token = annToken();
  const { session } = await running.host.createSession({ caller: ANN });
  const empty = (await running.host.createSession({ caller: ANN })).session;
  await running.host.startTurn({ caller: ANN, sessionId: session.id, message: "hello" });

  const raw = await call(running, "GET", `${HARNESS_PREFIX}/sessions?top_level=true`, { token });
  expect(raw.status).toBe(200);
  const items = raw.json.data.items as { id: string; last_user_request_at: string | null }[];
  const row = items.find((item: { id: string }) => item.id === session.id);
  expect(row).toBeDefined();
  expect(typeof row!.last_user_request_at).toBe("string");
  expect(Number.isNaN(Date.parse(row!.last_user_request_at as string))).toBe(false);
  expect(items.find((item) => item.id === empty.id)?.last_user_request_at).toBeNull();

  const sdk = createClient({ baseUrl: running.url, token });
  try {
    const listed = await sdk.sessions.list({ topLevel: true });
    const item = listed.items.find((one) => one.id === session.id);
    expect(item?.lastUserRequestAt).toBe(row!.last_user_request_at);
    expect(listed.items.find((one) => one.id === empty.id)?.lastUserRequestAt).toBeNull();
  } finally {
    await sdk.close();
  }
}, 30_000);

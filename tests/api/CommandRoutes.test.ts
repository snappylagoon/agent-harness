import { afterAll, beforeAll, expect, test } from "bun:test";
import { createClient } from "@agent-harness/client-sdk";
import { HARNESS_PREFIX } from "@agent-harness/protocol";
import { ANN, call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

let running: Running;
beforeAll(async () => {
  running = await startServer();
  await running.host.kernel.mount({ id: "commands-client", module: "@agent-harness/plugin-commands/Client" } as never);
  await running.host.kernel.mount({ id: "commands-sessions", module: "@agent-harness/plugin-commands/Sessions" } as never);
}, 30000);
afterAll(cleanup, 30000);

test("the SDK resolves a client command before session creation over the global route", async () => {
  const sdk = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
  try { expect(await sdk.commands.run({ command: "theme", arguments: "dark" })).toMatchObject({ kind: "client", clientAction: "set_theme", arguments: { mode: "dark" } }); }
  finally { sdk.close(); }
});
test("the previous session command URL remains compatible", async () => {
  const { session } = await running.host.createSession({ caller: ANN });
  const response = await call(running, "POST", `${HARNESS_PREFIX}/sessions/${session.id}/commands`, { body: { command: "theme", arguments: "light" } });
  expect(response.status).toBe(200);
  expect(response.json.data).toMatchObject({ kind: "client", client_action: "set_theme" });
});
test.each([["rename", "Example"], ["delete", ""]])("/%s without a session requires a chat", async (command, args) => {
  const response = await call(running, "POST", `${HARNESS_PREFIX}/commands/run`, { body: { command, arguments: args } });
  expect(response.json.error).toMatchObject({ code: "command_forbidden", details: { requires_session: true } });
});

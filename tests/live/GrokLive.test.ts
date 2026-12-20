import { describe, expect, test } from "bun:test";

import { AcpClient, GROK_DIALECT, descriptorOf, resolveExecutable } from "@agent-harness/harnesses";
import { HarnessId } from "@agent-harness/core";

const onPath = resolveExecutable(descriptorOf(HarnessId.Grok), process.env.PATH ?? "") !== null;
const live = process.env.AGH_LIVE_GROK === "1" && onPath;

describe.skipIf(!live)("grok over ACP, live", () => {
  test("initialize, authenticate with the cached login, open a session", async () => {
    const handlers = { onUpdate: () => undefined, onPermission: async () => ({ outcome: { outcome: "cancelled" as const } }), onTurnLost: () => undefined };
    const client = AcpClient.start({ dialect: GROK_DIALECT, cwd: process.cwd(), handlers, env: GROK_DIALECT.env(process.env) });
    try {
      const opened = await client.open(null);
      expect(opened.sessionId).not.toBe("");
    } finally {
      await client.close("the live check ended");
    }
  }, 60_000);
});

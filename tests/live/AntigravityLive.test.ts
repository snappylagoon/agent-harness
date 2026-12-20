import { describe, expect, test } from "bun:test";

import { AcpClient, ANTIGRAVITY_DIALECT, descriptorOf, resolveExecutable } from "@agent-harness/harnesses";
import { HarnessId } from "@agent-harness/core";

const onPath = resolveExecutable(descriptorOf(HarnessId.Antigravity), process.env.PATH ?? "") !== null;
const live = process.env.AGH_LIVE_ANTIGRAVITY === "1" && onPath;

describe.skipIf(!live)("antigravity over ACP, live", () => {
  test("initialize with the cached sign-in and open a session", async () => {
    const handlers = { onUpdate: () => undefined, onPermission: async () => ({ outcome: { outcome: "cancelled" as const } }), onTurnLost: () => undefined };
    const client = AcpClient.start({ dialect: ANTIGRAVITY_DIALECT, cwd: process.cwd(), handlers, env: ANTIGRAVITY_DIALECT.env(process.env) });
    try {
      const opened = await client.open(null);
      expect(opened.sessionId).not.toBe("");
    } finally {
      await client.close("the live check ended");
    }
  }, 60_000);
});

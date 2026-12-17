/**
 * Live gate for the grok harness: the real `grok agent stdio`, if the person has it installed and logged in. A PENDING GATE: not run
 * in the fast tier, not a golden step, and never run by the author of the change (no vendor login was available). It skips unless
 * `AGH_LIVE_GROK=1` is set AND `grok` is on the PATH, and it uses only the person's own cached login, never a key.
 *
 * What a green run settles, and what the code marks UNCONFIRMED until then:
 * - the `grok` version to record (`recordedVersion` of the descriptor in `availability/Descriptors.ts` is a placeholder);
 * - that `initialize` lists the auth method `cached_token` (`AcpAuthMethodId.CachedToken`) and `authenticate` accepts it;
 * - that a write is asked with `session/request_permission` before it happens (the `approvals: "hold"` capability);
 * - that `session/load` resumes (`options.resume`), and the real `session/update` kinds seen (docs/ACP.md).
 */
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

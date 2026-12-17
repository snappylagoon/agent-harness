/**
 * Live gate for the antigravity harness: the real `agy acp`, if the person has it installed and signed in. A PENDING GATE: not run
 * in the fast tier, not a golden step, and never run by the author of the change (no vendor login was available). It skips unless
 * `AGH_LIVE_ANTIGRAVITY=1` is set AND `agy` is on the PATH, and it uses only the person's own cached Google sign-in, never a key.
 *
 * What a green run settles, and what the code marks UNCONFIRMED until then:
 * - the `agy` version to record (`recordedVersion` and `minimumVersion` of the descriptor in `availability/Descriptors.ts` are placeholders);
 * - the `authMethods` ids `agy acp` advertises (the dialect calls no `authenticate`: `authenticateMethodId` is `null`);
 * - that a write is asked with `session/request_permission` before it happens (the `approvals: "hold"` capability);
 * - whether `agentCapabilities.loadSession` is true (`options.resume`), what `--gemini-dir` does, and any version quirk
 *   (`ANTIGRAVITY_VERSION_GATES`, empty until then). Record the findings in docs/ACP.md.
 */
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

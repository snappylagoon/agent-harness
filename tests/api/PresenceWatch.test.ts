import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { HOST_STREAMS } from "@agent-harness/api/Bindings";
import type { CallContext } from "@agent-harness/api/Context";

import { ANN, BOB, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// presence.watch: a snapshot, then the whole viewer list after each change; a session the caller may not view is refused.

let running: Running;
beforeAll(async () => {
  running = await startServer();
});
afterAll(cleanup);

const who = (caller: typeof ANN) => ({ caller, tenant: "default", scopes: ["*"] });
const report = (caller: typeof ANN, clientId: string, focused: string | null, typing = false) =>
  running.host.setPresence({ caller, clientId, visible: true, focusedSessionId: focused, typing });

type Viewer = { person_id: string; client_id: string; focused: boolean; typing: boolean };
const open = (sessionId: string, caller = ANN) => {
  const abort = new AbortController();
  const context = { host: running.host, caller: who(caller), signal: abort.signal } as unknown as CallContext;
  const items = HOST_STREAMS["presence.watch"]!(context, { sessionId });
  const next = async (): Promise<{ kind: string; viewers: Viewer[] }> => {
    const timer = setTimeout(() => abort.abort(), 3000);
    try {
      return (await items.next()).value!.event as { kind: string; viewers: Viewer[] };
    } finally {
      clearTimeout(timer);
    }
  };
  return { next, close: async () => { abort.abort(); await items.return(undefined); } };
};

describe("presence.watch", () => {
  test("yields a snapshot then deltas and hides sessions the caller cannot view", async () => {
    const sessionId = (await running.host.createSession({ caller: ANN })).session.id;
    report(ANN, "pw-a", sessionId);
    const watch = open(sessionId);
    expect(await watch.next()).toEqual({ kind: "snapshot", viewers: [{ person_id: "ann", client_id: "pw-a", focused: true, typing: false }] });
    report(ANN, "pw-a", sessionId, true);
    expect(await watch.next()).toEqual({ kind: "changed", viewers: [{ person_id: "ann", client_id: "pw-a", focused: true, typing: true }] });
    running.host.removePresence("pw-a");
    expect(await watch.next()).toEqual({ kind: "changed", viewers: [] });
    await watch.close();
    await expect(open(sessionId, BOB).next()).rejects.toMatchObject({ code: "session_not_found" });
  });

  test("a client id bound to another person is refused", async () => {
    report(ANN, "pw-bound", null);
    expect(() => report(BOB, "pw-bound", null)).toThrow();
    running.host.removePresence("pw-bound");
  });
});

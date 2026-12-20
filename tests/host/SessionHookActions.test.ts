import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HookDispatcher, HookEvent, TurnHooks } from "@agent-harness/agent";
import { MemoryBus } from "@agent-harness/event-bus";
import { NotificationKind } from "@agent-harness/protocol/NotificationKinds";
import { SessionHookActions } from "../../packages/host/src/SessionHookActions";

test("an operator command persists and receives only the committed approval metadata", async () => {
  const dir = mkdtempSync(join(tmpdir(), "session-hook-"));
  const dispatcher = new HookDispatcher();
  const bus = new MemoryBus();
  const file = join(dir, "scripts.json");
  const script = join(dir, "receive.js");
  const output = join(dir, "received.json");
  writeFileSync(script, "await Bun.write(Bun.argv[2], await Bun.stdin.text());");
  const actions = new SessionHookActions(file, dispatcher, async () => bus, () => "acme");
  try {
    expect(actions.set(NotificationKind.ApprovalNeeded, { executable: process.execPath, args: ["--no-env-file", script, output] })).not.toBeNull();
    expect(JSON.parse(readFileSync(file, "utf8"))[NotificationKind.ApprovalNeeded].args).toContain(script);
    const hooks = new TurnHooks({
      dispatcher, context: { sessionId: "s1", turnId: "t1", tenant: "acme" }, now: () => new Date(),
    });
    hooks.emit(HookEvent.SessionApproval, { ask_id: "a1", tool_name: "tool", session_type: "chat" });
    expect(await dispatcher.idle("t1", 5_000)).toBe(true);
    expect(JSON.parse(readFileSync(output, "utf8"))).toEqual({
      event: HookEvent.SessionApproval, kind: NotificationKind.ApprovalNeeded, at: expect.any(String),
      session_id: "s1", turn_id: "t1", ask_id: "a1",
    });
    expect(actions.view().scripts.find((row) => row.kind === NotificationKind.ApprovalNeeded)?.lastRun?.status).toBe("completed");
  } finally {
    actions.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

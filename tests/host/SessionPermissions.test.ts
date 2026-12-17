import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import type { IAccessPolicy } from "@agent-harness/sessions/Access";
import { quietChat } from "./QuietChat";
import { FILES } from "../support/FileTools";

// What a session's own permissions (the composer's choices) do to a turn that writes a file: manual holds it, a manual session with edit-tool allow rules (the retired Accept edits, still honoured) and Full access let it run.
// The session's settings used to reach the loop only as a request, so a choice wider than the agent's own mode failed the turn (`permissions_not_allowed`).

const operator = AiCallerSchema.parse({ id: "ann" });

/** Ann owns her sessions and may widen them (the operator right: `canConfigureTypes`). */
const policy: IAccessPolicy = (() => {
  const owner = new OwnerOnly();
  return {
    canView: (c, s) => owner.canView(c, s),
    canRun: (c, s) => owner.canRun(c, s),
    canAdmin: (c, s) => owner.canAdmin(c, s),
    canSearchMemory: () => true,
    canSearchHistory: () => true,
    canReadFull: () => true,
    canConfigureTypes: (c) => c.id === "ann" || c.id === "quiet-chat",
    visibility: (c) => owner.visibility(c),
  };
})();
const hosts: IHost[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a temp file the OS still holds
    }
  }
});

async function open(): Promise<{ host: IHost; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), "host-permissions-"));
  dirs.push(dir);
  const replies = [{ tools: [{ name: "file_write", input: { op: "write", path: "out.txt", content: "written" } }] }, "done"];
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies, cycle: true } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { root: dir, tools: [...FILES] } },
    ] as never,
    agent: { model: "fake:scripted" },
    access: policy,
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await quietChat(host);
  return { host, dir };
}

async function turnOf(host: IHost, config: object | null): Promise<{ state: string; error: string }> {
  const { session } = await host.createSession({ caller: operator });
  if (config !== null) {
    await host.updateSessionSettings({ caller: operator, sessionId: session.id, config: config as never });
  }
  const out = await host.startTurn({ caller: operator, sessionId: session.id, message: "write it" });
  // a session that asks leaves its turn held for an answer: after a moment it is held, and the test cancels it
  const stop = Date.now() + (config === null ? 2_500 : 20_000);
  while (Date.now() < stop) {
    const got = await host.getTurn({ caller: operator, sessionId: session.id, turnId: out.turn!.id });
    if (got.turn.state === "awaiting_approval") {
      await host.cancelTurn({ caller: operator, sessionId: session.id, turnId: out.turn!.id } as never);
      return { state: "held", error: "" };
    }
    if (!["pending", "running"].includes(got.turn.state)) {
      return { state: got.turn.state, error: JSON.stringify(got.turn.snapshot["cause"] ?? got.turn.snapshot["error"] ?? "") };
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (config === null) {
    await host.cancelTurn({ caller: operator, sessionId: session.id, turnId: out.turn!.id } as never);
    return { state: "held", error: "" };
  }
  throw new Error("STALE: the turn did not end");
}

describe("a session's permissions", () => {
  test("with none of its own, the write is asked about and nothing is written", async () => {
    const { host, dir } = await open();
    const ran = await turnOf(host, null);
    expect(ran.state).toBe("held");
    expect(existsSync(join(dir, "out.txt"))).toBe(false);
  });

  test.each([
    ["manual with edit-tool allow rules", { agent: { permissions: { mode: "manual", allow: ["file_write", "move_file"] } } }],
    ["Full access", { agent: { permissions: { mode: "bypass_permissions", allow: [] } } }],
  ])("%s lets the write run without asking", async (_name, config) => {
    const { host, dir } = await open();
    const ran = await turnOf(host, config);
    expect(ran).toMatchObject({ state: "final_answer" });
    expect(existsSync(join(dir, "out.txt"))).toBe(true);
  });
});

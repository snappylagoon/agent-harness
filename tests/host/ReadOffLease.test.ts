import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { FILES } from "../support/FileTools";
import { quietChat } from "./QuietChat";

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];
const SETTLES_MS = 2_000;
const STILL_WAITING_MS = 400;

async function open(): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "read-off-lease-"));
  dirs.push(dir);
  const reply = { text: "Done.", usage: { input: 10, output: 5 } };
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [reply, reply] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { tools: [...FILES] } },
    ] as never,
    workspaces: join(dir, "workspaces"),
    workspaceFolders: join(dir, "state", "workspace-folders.json"),
    projects: join(dir, "projects"),
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await quietChat(host);
  return host;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

type Ids = { readonly sessionId: string; readonly turnId: string };
type Call = (host: IHost, ids: Ids) => Promise<unknown>;

const READS: readonly (readonly [string, Call])[] = [
  ["sessions.activity", (host) => host.listSessionActivity({ caller: ann })],
  ["sessions.attention", (host) => host.listSessionAttention({ caller: ann })],
  ["approvals.pending", (host, { sessionId }) => host.listPendingApprovals({ caller: ann, sessionId })],
  ["approvals.waiting", (host) => host.listWaiting({ caller: ann })],
  ["approvals.inbox", (host) => host.listApprovalInbox({ caller: ann })],
  ["sessions.context.measure", (host, { sessionId }) => host.measureContext({ caller: ann, sessionId })],
  ["turns.list", (host, { sessionId }) => host.listTurns({ caller: ann, sessionId })],
  ["turns.messages.list", (host, { sessionId, turnId }) => host.listTurnMessages({ caller: ann, sessionId, turnId })],
  ["turns.get", (host, { sessionId, turnId }) => host.getTurn({ caller: ann, sessionId, turnId })],
  ["turns.tool_results", (host, { sessionId, turnId }) => host.getToolResults({ caller: ann, sessionId, turnId, toolUseIds: [] })],
  ["turns.queue.list", (host, { sessionId }) => host.listQueue({ caller: ann, sessionId })],
  ["projects.list", (host) => host.listProjects({ caller: ann })],
  ["projects.summaries", (host) => host.listProjectSummaries({ caller: ann })],
  ["projects.session_project", (host, { sessionId }) => host.getSessionProject({ caller: ann, sessionId })],
];

async function seeded(host: IHost): Promise<Ids> {
  const { session } = await host.createSession({ caller: ann });
  const { turn } = await host.generate({ caller: ann, sessionId: session.id, message: "hello" });
  return { sessionId: session.id, turnId: turn.id };
}

/** Holds the write lease until `open()` is called. */
async function holdLease(host: IHost): Promise<{ open: () => void; done: Promise<void> }> {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  let held!: () => void;
  const entered = new Promise<void>((resolve) => { held = resolve; });
  const done = host.withEnv(async (env) => { await env.uow.sessions.get("none"); held(); await gate; });
  await entered;
  return { open, done };
}

const raced = (call: Promise<unknown>, ms: number): Promise<"settled" | "waiting"> =>
  Promise.race([call.then(() => "settled" as const, () => "settled" as const), new Promise<"waiting">((resolve) => setTimeout(() => resolve("waiting"), ms))]);

describe("a read method while another flow holds the write lease", () => {
  test.each(READS)("%s settles before the lease is released", async (_name, call) => {
    const host = await open();
    const ids = await seeded(host);
    const lease = await holdLease(host);
    try {
      expect(await raced(call(host, ids), SETTLES_MS)).toBe("settled");
    } finally {
      lease.open();
      await lease.done;
    }
  }, 30_000);

  test("turns.queue.withdraw (a write) still waits for the lease", async () => {
    const host = await open();
    const { sessionId } = await seeded(host);
    const lease = await holdLease(host);
    try {
      const withdrawing = host.withdrawRequest({ caller: ann, sessionId, requestId: "none" });
      expect(await raced(withdrawing, STILL_WAITING_MS)).toBe("waiting");
      lease.open();
      expect(await raced(withdrawing, SETTLES_MS)).toBe("settled");
    } finally {
      lease.open();
      await lease.done;
    }
  }, 30_000);
});

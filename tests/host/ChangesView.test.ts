import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { EventType, MemoryBus } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { ChangeGap, DomainChange, IHost } from "@agent-harness/host";
import { changesView } from "@agent-harness/host/methods/Changes";
import { newSessionApprovalAsk, newSessionJob } from "@agent-harness/sessions";

// `host.changes()` is a view over the bus: each watched write is one change with the seq of its event (docs/EVENT_BUS.md).

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-chg-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello", "again"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  return host;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

/** Collect from the replay of the whole log until `done` says so (or 5 s pass). */
async function collect(host: IHost, done: (heard: (DomainChange | ChangeGap)[]) => boolean): Promise<(DomainChange | ChangeGap)[]> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 5000);
  const heard: (DomainChange | ChangeGap)[] = [];
  for await (const item of host.changes({ after: 0, signal: abort.signal })) {
    heard.push(item);
    if (done(heard)) {
      break;
    }
  }
  clearTimeout(timer);
  return heard;
}

const lines = (heard: readonly (DomainChange | ChangeGap)[]): string[] =>
  heard.map((item) => (item.kind === "gap" ? "gap" : "change" in item ? `${item.kind}:${item.change}` : item.kind));

describe("every watched write is one change with a seq", () => {
  test("a session, a turn, a job and an ask", async () => {
    const host = await open();
    const { session } = await host.createSession({ caller: ann });
    const { turn } = await host.generate({ caller: ann, sessionId: session.id, message: "hi" });
    const job = newSessionJob({ sessionId: session.id, turnId: turn.id, callId: "c1", tool: "slow", startedAt: new Date() });
    const ask = newSessionApprovalAsk({ askId: "a1", rootSessionId: session.id, raisedSessionId: session.id, raisedTurnId: turn.id, path: [session.id], tool: "write", createdAt: new Date() });
    await host.withEnv(async (env) => {
      await env.uow.jobs.add(job);
      await env.uow.approvalAsks.add(ask);
    });
    await host.withEnv(async (env) => {
      await env.uow.jobs.finish(job.id, { state: "succeeded", output: "ok", at: new Date() });
      await env.uow.approvalAsks.close(ask.id, { state: "answered" as never, at: new Date() });
    });
    const heard = await collect(host, (all) => lines(all).includes("approval:settled"));
    const seen = lines(heard);
    for (const line of ["session:created", "turn:started", "turn:ended", "job:started", "approval:raised", "job:settled", "approval:settled"]) {
      expect(seen).toContain(line);
    }
    const seqs = heard.map((item) => (item.kind === "gap" ? 0 : item.seq));
    expect(seqs.every((seq) => seq > 0)).toBe(true);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
  });

  test("a memory change", async () => {
    const host = await open();
    const { session } = await host.createSession({ caller: ann });
    await host.generate({ caller: ann, sessionId: session.id, message: "hi" });
    await host.addMemory({ caller: ann, sessionId: session.id, kind: "preference", statement: "Ann keeps owls" });
    const heard = await collect(host, (all) => all.some((item) => item.kind === "memory"));
    expect(heard.find((item) => item.kind === "memory")).toMatchObject({ kind: "memory", sessionId: session.id, memory: { action: "added" } });
  });
});

describe("turn changes", () => {
  test("the end-of-turn snapshot is one turn_changes change with the number of files", async () => {
    const host = await open();
    const { session } = await host.createSession({ caller: ann });
    await (await host.bus()).publish({ type: EventType.TurnChangesRecorded, source: "host", subject: session.id, data: { session_id: session.id, tenant: host.tenant, turn_id: "t1", files: 3 } });
    const heard = await collect(host, (all) => all.some((item) => item.kind === "turn_changes"));
    expect(heard.find((item) => item.kind === "turn_changes")).toMatchObject({ kind: "turn_changes", sessionId: session.id, turnId: "t1", files: 3 });
  });
});

describe("what the old poll got wrong", () => {
  test("a delete of a session nobody had seen is reported", async () => {
    const host = await open();
    const { session } = await host.createSession({ caller: ann });
    await host.deleteSession({ caller: ann, sessionId: session.id });
    const heard = await collect(host, (all) => all.some((item) => item.kind === "session" && "change" in item && item.change === "deleted"));
    expect(heard.at(-1)).toMatchObject({ kind: "session", change: "deleted", sessionId: session.id });
  });

  test("a session committed late, with an older time than a later one, is still delivered", async () => {
    const host = await open();
    const { session: first } = await host.createSession({ caller: ann });
    const { session: later } = await host.createSession({ caller: ann });
    // written after `later`, but stamped before `first`: a mark on updatedAt would have passed it
    await host.withEnv((env) => env.uow.sessions.add({ ...first, id: "late-old", createdAt: new Date(0), updatedAt: new Date(0) }));
    const heard = await collect(host, (all) => all.some((item) => item.kind === "session" && item.sessionId === "late-old" && item.change === "created"));
    const ids = heard.flatMap((item) => (item.kind === "session" && item.change === "created" ? [item.sessionId] : []));
    expect(ids).toEqual([first.id, later.id, "late-old"]);
  });

  test("300 sessions are all delivered, none truncated", async () => {
    const host = await open();
    const { session } = await host.createSession({ caller: ann });
    await host.withEnv(async (env) => {
      for (let n = 0; n < 299; n += 1) {
        await env.uow.sessions.add({ ...session, id: `bulk-${n}` });
      }
    });
    const heard = await collect(host, (all) => all.filter((item) => item.kind === "session").length >= 300);
    expect(heard.filter((item) => item.kind === "session")).toHaveLength(300);
  });
});

describe("a cursor below the retention floor", () => {
  test("gets a gap first (the floor and the head), passed through as it came", async () => {
    const bus = new MemoryBus({ retention: { maxEvents: 2 } });
    for (const id of ["a", "b", "c", "d", "e"]) {
      await bus.publish({ type: EventType.SessionDeleted, source: "host", subject: id, data: { session_id: id } });
    }
    const abort = new AbortController();
    const heard: (DomainChange | ChangeGap)[] = [];
    const host = { tenant: "default" } as never;
    for await (const item of changesView(host, bus, () => 1, { after: 0, signal: abort.signal })) {
      heard.push(item);
      abort.abort();
    }
    expect(heard[0]).toMatchObject({ kind: "gap", floor: 4, head: 5 });
  });
});

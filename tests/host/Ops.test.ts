import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { AiCaller } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { newSessionJob } from "@agent-harness/sessions";

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const dirs: string[] = [];
const hosts: IHost[] = [];

/** An owner-only policy whose operators are the callers named here (none by default). */
class Operators extends OwnerOnly {
  constructor(private readonly names: readonly string[]) {
    super();
  }

  override canConfigureTypes(caller: AiCaller): boolean {
    return this.names.includes(caller.id);
  }
}

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "host-ops-"));
  dirs.push(dir);
  return dir;
}

async function open(options: Partial<HostOptions> = {}): Promise<IHost> {
  const dir = folder();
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
    ...options,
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

/** A session of ann's with one finished turn. */
async function withTurn(host: IHost): Promise<{ sessionId: string; turnId: string }> {
  const { session } = await host.createSession({ caller: ann });
  const { turn } = await host.generate({ caller: ann, sessionId: session.id, message: "hi" });
  return { sessionId: session.id, turnId: turn.id };
}

describe("traces", () => {
  test("a caller who may view the session reads the spans, the lines and the built trace", async () => {
    const host = await open({ trace: { directory: folder(), flushSeconds: 0 } });
    const { sessionId, turnId } = await withTurn(host);
    expect((await host.getTurnTrace({ caller: ann, sessionId, turnId })).spans.length).toBeGreaterThan(0);
    const lines: unknown[] = [];
    for await (const line of host.streamTurnTrace({ caller: ann, sessionId, turnId, detail: "summary" })) {
      lines.push(line);
    }
    expect(lines.length).toBeGreaterThan(0);
    expect((await host.buildSessionTrace({ caller: ann, sessionId })).sessionId).toBe(sessionId);
  });

  test("another caller is told the session is not found, by every method", async () => {
    const host = await open({ trace: { directory: folder(), flushSeconds: 0 } });
    const { sessionId, turnId } = await withTurn(host);
    await expect(host.getTurnTrace({ caller: bob, sessionId, turnId })).rejects.toMatchObject({ code: "session_not_found" });
    await expect(host.streamTurnTrace({ caller: bob, sessionId, turnId }).next()).rejects.toMatchObject({ code: "session_not_found" });
    await expect(host.buildSessionTrace({ caller: bob, sessionId })).rejects.toMatchObject({ code: "session_not_found" });
  });

  test.each([
    ["an unknown turn", "turn_not_found"],
    ["no trace store", "trace_not_configured"],
  ])("%s is refused %s", async (label, code) => {
    const host = await open(label === "no trace store" ? {} : { trace: { directory: folder() } });
    const { sessionId, turnId } = await withTurn(host);
    const turn = label === "no trace store" ? turnId : "no-such-turn";
    await expect(host.getTurnTrace({ caller: ann, sessionId, turnId: turn })).rejects.toMatchObject({ code });
  });

  test("building a trace with no trace store is refused", async () => {
    const host = await open();
    const { sessionId } = await withTurn(host);
    await expect(host.buildSessionTrace({ caller: ann, sessionId })).rejects.toMatchObject({ code: "trace_not_configured" });
  });
});

describe("jobs", () => {
  async function withJob(host: IHost): Promise<{ sessionId: string; jobId: string }> {
    const { sessionId, turnId } = await withTurn(host);
    const job = newSessionJob({ sessionId, turnId, callId: "c1", tool: "slow", startedAt: new Date(), callerId: ann.id });
    await host.withEnv((env) => env.uow.jobs.add(job));
    return { sessionId, jobId: job.id };
  }

  test("list and get for the viewer; list for another caller is not found, get is job_not_found", async () => {
    const host = await open();
    const { sessionId, jobId } = await withJob(host);
    expect((await host.listJobs({ caller: ann, sessionId })).map((job) => job.id)).toEqual([jobId]);
    expect((await host.listJobs({ caller: ann, sessionId, states: ["failed"] }))).toEqual([]);
    expect((await host.getJob({ caller: ann, jobId })).tool).toBe("slow");
    await expect(host.listJobs({ caller: bob, sessionId })).rejects.toMatchObject({ code: "session_not_found" });
    await expect(host.getJob({ caller: bob, jobId })).rejects.toMatchObject({ code: "job_not_found" });
    await expect(host.getJob({ caller: ann, jobId: "j_none" })).rejects.toMatchObject({ code: "job_not_found" });
  });

  test("cancel closes a job of no running process once; another caller cannot", async () => {
    const host = await open();
    const { jobId } = await withJob(host);
    await expect(host.cancelJob({ caller: bob, jobId })).rejects.toMatchObject({ code: "job_not_found" });
    const first = await host.cancelJob({ caller: ann, jobId });
    expect([first.canceled, first.job.state]).toEqual([true, "canceled"]);
    expect((await host.getJob({ caller: ann, jobId })).state).toBe("canceled");
    expect((await host.cancelJob({ caller: ann, jobId })).canceled).toBe(false);
  });
});

describe("admin", () => {
  test.each([
    ["an operator", ["ann"], true],
    ["a caller who is not one", [], false],
  ])("%s", async (_label, names, allowed) => {
    const host = await open({ access: new Operators(names) });
    expect(host.isOperator(ann)).toBe(allowed);
    const drain = host.adminDrain({ caller: ann });
    const collect = host.adminCollectFiles({ caller: ann });
    if (allowed) {
      expect(await drain).toBeNull();
      await expect(collect).rejects.toMatchObject({ code: "files_not_configured" });
    } else {
      await expect(drain).rejects.toMatchObject({ code: "session_forbidden" });
      await expect(collect).rejects.toMatchObject({ code: "session_forbidden" });
    }
  });

  test("a limit out of range is invalid_input", async () => {
    const host = await open({ access: new Operators(["ann"]) });
    await expect(host.adminCollectFiles({ caller: ann, limit: 0 })).rejects.toMatchObject({ code: "invalid_input" });
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { AiCaller } from "@agent-harness/core/Caller";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { EventType } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { DrainTiming, HostOptions, IHost } from "@agent-harness/host";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { SessionTurnState, TurnEventKind, newSessionJob, newSessionTurn } from "@agent-harness/sessions";

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

class Operators extends OwnerOnly {
  constructor(private readonly name = "ann") {
    super();
  }

  override canConfigureTypes(caller: AiCaller): boolean {
    return caller.id === this.name;
  }
}

/** A clock the drain reads: each sleep moves it, and `onSleep` may change the store meanwhile. */
function fakeTiming(): DrainTiming & { onSleep: () => Promise<void> } {
  let now = 0;
  const timing = {
    onSleep: async (): Promise<void> => undefined,
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
      await timing.onSleep();
    },
  };
  return timing;
}

async function open(options: Partial<HostOptions> = {}): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-drain-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    embedding: "none",
    access: new Operators(),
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
      // a file the OS still holds is a temp file
    }
  }
});

/** A session of ann's with a turn that is `running` and that no process executes. */
async function withRunningTurn(host: IHost, extra: { parentTurnId?: string } = {}): Promise<{ sessionId: string; turnId: string }> {
  const { session } = await host.createSession({ caller: ann });
  const turn = await host.withEnv(async (env) => {
    const stored = (await env.uow.sessions.get(session.id))!;
    const added = newSessionTurn({ sessionId: session.id, originTimelineId: stored.activeTimelineId!, depth: 0, startedAt: new Date(), ...extra });
    await env.uow.turns.add(added);
    return added;
  });
  return { sessionId: session.id, turnId: turn.id };
}

const stateOf = (host: IHost, turnId: string) => host.withEnv((env) => env.uow.turns.stateOf(turnId));

describe("host.drain", () => {
  test("an idle host answers with zeros and refuses new turns from then on", async () => {
    const timing = fakeTiming();
    const host = await open({ drainTiming: timing });
    const { session } = await host.createSession({ caller: ann });
    expect(host.draining).toBe(false);
    expect(await host.hostDrain({ caller: ann })).toMatchObject({
      draining: true,
      turnsEnded: 0,
      turnsWaiting: 0,
      turnsCancelled: 0,
      delegatesCancelled: 0,
      jobsCancelled: 0,
      timedOut: false,
      errors: [],
    });
    expect(host.draining).toBe(true);
    await expect(host.startTurn({ caller: ann, sessionId: session.id, message: "hi" })).rejects.toMatchObject({ code: AiErrorCode.ShuttingDown });
    await expect(host.steer({ caller: ann, sessionId: session.id, message: "hi", mode: "inject" } as never)).rejects.toMatchObject({ code: AiErrorCode.ShuttingDown });
  });

  test("only an operator may drain, and a refused call leaves the host open", async () => {
    const host = await open({ access: new Operators("nobody") });
    await expect(host.hostDrain({ caller: ann })).rejects.toMatchObject({ code: "session_forbidden" });
    expect(host.draining).toBe(false);
  });

  test("a turn that ends within the timeout is counted ended, not cancelled", async () => {
    const timing = fakeTiming();
    const host = await open({ drainTiming: timing });
    const { turnId } = await withRunningTurn(host);
    timing.onSleep = async () => {
      await host.withEnv(async (env) => {
        await env.uow.turns.move((await env.uow.turns.get(turnId))!, { kind: TurnEventKind.End, to: SessionTurnState.FinalAnswer });
      });
    };
    expect(await host.hostDrain({ caller: ann, timeoutSeconds: 10 })).toMatchObject({ turnsEnded: 1, turnsCancelled: 0, timedOut: false });
  });

  test.each([
    ["a turn", false, { turnsCancelled: 1, delegatesCancelled: 0 }],
    ["a delegate", true, { turnsCancelled: 1, delegatesCancelled: 1 }],
  ])("%s still running when the time is up is cancelled", async (_label, delegate, counts) => {
    const timing = fakeTiming();
    const host = await open({ drainTiming: timing });
    const parent = delegate ? await withRunningTurn(host) : null;
    const { turnId } = await withRunningTurn(host, parent === null ? {} : { parentTurnId: parent.turnId });
    const out = await host.hostDrain({ caller: ann, timeoutSeconds: 2 });
    expect(out).toMatchObject({ ...counts, timedOut: true });
    // the clock moved by the timeout and no more
    expect(timing.now()).toBe(2000);
    expect((await host.withEnv((env) => env.uow.turns.liveness(turnId)))?.cancelReason).toBe("host_draining");
  });

  test("with cancel_after_timeout off the turn is left running and reported", async () => {
    const host = await open({ drainTiming: fakeTiming() });
    const { turnId } = await withRunningTurn(host);
    expect(await host.hostDrain({ caller: ann, timeoutSeconds: 1, cancelAfterTimeout: false })).toMatchObject({ turnsCancelled: 0, turnsRunning: 1, timedOut: true });
    expect(await stateOf(host, turnId)).toBe(SessionTurnState.Running);
  });

  test("a running job is cancelled", async () => {
    const host = await open({ drainTiming: fakeTiming() });
    const { sessionId, turnId } = await withRunningTurn(host);
    const job = newSessionJob({ sessionId, turnId, callId: "c1", tool: "slow", startedAt: new Date(), callerId: ann.id });
    await host.withEnv((env) => env.uow.jobs.add(job));
    const out = await host.hostDrain({ caller: ann, timeoutSeconds: 0 });
    expect(out.jobsCancelled).toBe(1);
    expect((await host.getJob({ caller: ann, jobId: job.id })).state).toBe("canceled");
  });

  test("a second call answers with the first outcome and does no new work", async () => {
    const host = await open({ drainTiming: fakeTiming() });
    const first = await host.hostDrain({ caller: ann });
    await withRunningTurn(host);
    expect(await host.hostDrain({ caller: ann, timeoutSeconds: 99 })).toEqual(first);
  });

  test("with restart the host.restarting event is stored before the drain waits", async () => {
    const timing = fakeTiming();
    const host = await open({ drainTiming: timing });
    await withRunningTurn(host);
    const seen: string[] = [];
    timing.onSleep = async () => {
      const read = await (await host.bus()).read([EventType.HostRestarting], 0, 10);
      seen.splice(0, seen.length, ...read.events.map((event) => event.type));
    };
    await host.hostDrain({ caller: ann, timeoutSeconds: 1, restart: true, pendingSwap: "swap-1" });
    // the one sleep of the wait found it already stored
    expect(seen).toEqual([EventType.HostRestarting]);
  });
});

describe("recovery on start", () => {
  async function jobsAfterStart(previousWorker: string | undefined): Promise<string[]> {
    const host = await open(previousWorker === undefined ? {} : { previousWorker });
    const { sessionId, turnId } = await withRunningTurn(host);
    const jobs = ["w-old", "w-live"].map((workerId) => newSessionJob({ sessionId, turnId, callId: workerId, tool: "slow", startedAt: new Date(), callerId: ann.id, workerId }));
    await host.withEnv(async (env) => {
      for (const job of jobs) {
        await env.uow.jobs.add(job);
      }
    });
    await host.start();
    return await host.withEnv(async (env) => await Promise.all(jobs.map(async (job) => (await env.uow.jobs.get(job.id))!.state)));
  }

  test.each([
    ["the previous worker is named: its job is lost at once, another worker's is untouched", "w-old", ["lost", "running"]],
    ["no previous worker: nothing is swept at start", undefined, ["running", "running"]],
  ])("%s", async (_label, previous, states) => {
    expect(await jobsAfterStart(previous)).toEqual(states);
  });
});

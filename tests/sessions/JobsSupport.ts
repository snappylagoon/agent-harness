import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { aiMessageText } from "@agent-harness/core/Messages";
import { ManualClock } from "@agent-harness/core/Clock";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import {
  type SessionJob,
  type SessionTurn,
  SessionTurnState,
  newSessionJob,
  sessionMessageOf,
} from "@agent-harness/sessions/records/index";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { SessionJobHost } from "@agent-harness/sessions/services/SessionJobs";
import { type SessionEnv, createSessionEnv } from "@agent-harness/sessions/services/Support";
import { newTurnRequest, turnRequestStored } from "@agent-harness/sessions/services/TurnRunner";
import type { IAiJobHost } from "@agent-harness/agent/tools/Jobs";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fileUnit } from "../db/support";
import { START, ann, freshEnv, seedSession, seedTurn, sourceOf, userMessage } from "./ServicesCSupport";

export { ann, bob, START, until } from "./ServicesCSupport";

export type JobWorld = Awaited<ReturnType<typeof freshEnv>>;

/** An in-memory session with a scripted model that answers `answers`, one per turn run. */
export async function jobWorld(...answers: string[]): Promise<JobWorld> {
  const script = (answers.length > 0 ? answers : ["ok"]).map((text) => answer(text));
  return await freshEnv(new ScriptedGenerator(...script));
}

/** A turn that ran for real (`generate`) and ended: the user's message and the answer are its messages. */
export async function endedTurn(world: JobWorld, text: string): Promise<SessionTurn> {
  const out = await generate(world.env, { caller: ann, sessionId: world.session.id, message: text });
  await world.uow.commit();
  return out.turn;
}

/** A turn that is `running` and nobody executes: what a job started in a turn hangs from. Has its user message. */
export async function runningTurn(world: JobWorld, depth = 1): Promise<SessionTurn> {
  const turn = await seedTurn(world.uow, world.session, world.timeline, depth, {
    state: SessionTurnState.Running,
    claimedBy: "w1",
    startedAt: START,
    lastEventAt: START,
    request: turnRequestStored(newTurnRequest({ caller: ann, message: "start the work" })),
  });
  await world.uow.messages.append(sessionMessageOf(turn.id, 0, userMessage(`m-${depth}`, "start the work")));
  await world.uow.commit();
  return turn;
}

export function hostOf(world: JobWorld, turn: SessionTurn, worker = "w1"): SessionJobHost {
  return new SessionJobHost(world.env, world.session.id, turn.id, worker);
}

/** A job whose work waits until `release` is called (or its signal fires): resolves with `output`. */
export function gated(output = "done"): {
  readonly run: (signal: AbortSignal) => Promise<string>;
  readonly release: () => void;
  readonly fail: (message: string) => void;
} {
  let release: () => void = () => undefined;
  let fail: (message: string) => void = () => undefined;
  const wait = new Promise<string>((resolve, reject) => {
    release = () => resolve(output);
    fail = (message) => reject(new Error(message));
  });
  return {
    run: async (signal) => {
      signal.addEventListener("abort", () => fail("aborted"), { once: true });
      return await wait;
    },
    release,
    fail,
  };
}

export async function startGated(host: IAiJobHost, tool = "run_tests", output = "212 passed"): Promise<{
  readonly job: Awaited<ReturnType<IAiJobHost["start"]>>;
  readonly release: () => void;
}> {
  const work = gated(output);
  const job = await host.start({ tool, callId: "call-1", caller: ann, run: work.run });
  return { job, release: work.release };
}

/** A job row already closed `succeeded`, as a host leaves it before it delivers it. */
export async function closedJob(world: JobWorld, turn: SessionTurn, init: Partial<SessionJob> = {}): Promise<SessionJob> {
  const job = newSessionJob({
    sessionId: world.session.id,
    turnId: turn.id,
    callId: "call-1",
    tool: "run_tests",
    startedAt: START,
    callerId: "ann",
    state: "succeeded",
    output: "212 passed",
    finishedAt: START,
    workerId: "w1",
    ...init,
  });
  await world.uow.jobs.add(job);
  await world.uow.commit();
  return job;
}

/** The text of a message the job delivery queued or started a turn with. */
export function textOf(turn: SessionTurn): string {
  const message = turn.request["message"] as Parameters<typeof aiMessageText>[0];
  return aiMessageText(message);
}

/** Two units of work on one database file: the turn's own, and what a job or another process uses. */
export async function twoConnections(...answers: string[]): Promise<{
  readonly env: SessionEnv;
  readonly other: ISessionUnitOfWork;
  readonly world: JobWorld;
}> {
  const path = join(mkdtempSync(join(tmpdir(), "jobs-")), "jobs.sqlite");
  const first = fileUnit(path, true);
  const seeded = await seedSession(first, { ownerId: "ann" });
  await first.commit();
  const script = (answers.length > 0 ? answers : ["ok"]).map((text) => answer(text));
  const clock = new ManualClock(new Date());
  const env = createSessionEnv({
    uow: first,
    clock,
    agents: sourceOf(new ScriptedGenerator(...script), { clock }),
    heartbeatSeconds: 0,
    openUnit: () => fileUnit(path, false),
  });
  const other = fileUnit(path, false);
  const world = { env, uow: first, clock, open: null, ...seeded } as unknown as JobWorld;
  return { env, other, world };
}

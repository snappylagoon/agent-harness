import { describe, expect, test } from "bun:test";

import { TurnTrigger } from "@agent-harness/core/TurnTrigger";
import { AiJobState, jobResultText } from "@agent-harness/agent/tools/Jobs";
import { SessionJobDelivery, SessionMoveKind, SessionRequestKind, SessionRequestState, SessionState, SessionTurnState, TurnEventKind } from "@agent-harness/sessions/records/index";
import { requestCancel } from "@agent-harness/sessions/services/SessionCancel";
import {
  SessionJobHost,
  cancelJob,
  deliverJob,
  getJob,
  listJobs,
  recoverLostJobs,
} from "@agent-harness/sessions/services/SessionJobs";
import { recoverStaleTurns, sayCanceled } from "@agent-harness/sessions/services/SessionRecovery";
import { executeTurn } from "@agent-harness/sessions/services/SessionTurns";
import {
  ann,
  bob,
  closedJob,
  endedTurn,
  gated,
  hostOf,
  jobWorld,
  runningTurn,
  startGated,
  textOf,
  twoConnections,
} from "./JobsSupport";

describe("start: a job is stored before the work is heard of", () => {
  test.each(["concurrent", "serialized"])("%s driver delivers after the originating unit closes", async driver => {
    const { env, other, world } = await twoConnections();
    const turn = await runningTurn(world);
    const source = driver === "serialized" ? { ...env, openUnit: null, openAssignmentUnit: env.openUnit! } : env;
    const host = new SessionJobHost(source, world.session.id, turn.id, "w1");
    const { job, release } = await startGated(host);
    await env.uow[Symbol.asyncDispose]();

    const seen = await other.jobs.get(job.id);
    await other.commit();
    expect(seen).toMatchObject({ id: job.id, state: AiJobState.Running, turnId: turn.id, workerId: "w1", callerId: "ann", tool: "run_tests" });
    expect(job.id).toMatch(/^j_[0-9a-f]{12}$/);

    release();
    await host.idle();
    const done = await other.jobs.get(job.id);
    await other.commit();
    expect(done).toMatchObject({ state: AiJobState.Succeeded, output: "212 passed", delivery: SessionJobDelivery.Steered });
    expect(done?.deliveredAt).not.toBeNull();
  });

  test("a throw ends it failed with the message, and it is delivered as failed", async () => {
    const world = await jobWorld();
    const turn = await runningTurn(world);
    const host = hostOf(world, turn);
    const settled: string[] = [];
    host.onSettled((job) => {
      settled.push(`${job.state}:${job.error}`);
    });
    const job = await host.start({
      tool: "build",
      callId: "c1",
      caller: ann,
      run: async () => {
        throw new Error("the compiler fell over");
      },
    });
    await host.idle();
    expect((await host.get(job.id))?.state).toBe(AiJobState.Failed);
    expect(settled).toEqual(["failed:the compiler fell over"]);
    const steers = await world.uow.requests.steers(world.session.id);
    expect(steers).toHaveLength(1);
    expect(jobResultText({ ...job, state: "failed", error: "the compiler fell over" })).toContain("failed");
  });

  test("a job past its time is cancelled and delivered as canceled", async () => {
    const world = await jobWorld();
    const turn = await runningTurn(world);
    const host = hostOf(world, turn);
    const work = gated();
    const job = await host.start({ tool: "slow", callId: "c1", caller: ann, run: work.run, timeoutSeconds: 0.02 });
    await host.idle();
    const stored = await world.uow.jobs.get(job.id);
    expect(stored).toMatchObject({ state: AiJobState.Canceled, error: "timed out after 0.02 seconds" });
  });
});

describe("a job with no deadline", () => {
  test("timeoutSeconds omitted starts no timer: all jobs start with unlimited time by default", async () => {
    const world = await jobWorld();
    const turn = await runningTurn(world);
    const host = hostOf(world, turn);
    const work = gated();
    const job = await host.start({ tool: "run_tests", callId: "c0", caller: ann, run: work.run });
    await Bun.sleep(30);
    expect((await host.get(job.id))?.state).toBe(AiJobState.Running);
    work.release();
    await host.idle();
    expect((await host.get(job.id))?.state).toBe(AiJobState.Succeeded);
  });

  test("timeoutSeconds null starts no timer: the job ends when its work does", async () => {
    const world = await jobWorld();
    const turn = await runningTurn(world);
    const host = hostOf(world, turn);
    const work = gated();
    const job = await host.start({ tool: "agent", callId: "c1", caller: ann, run: work.run, timeoutSeconds: null });
    await Bun.sleep(30);
    expect((await host.get(job.id))?.state).toBe(AiJobState.Running);
    await host.cancel(job.id);
    await host.idle();
  });
});

describe("delivery: the three places the origin turn can be", () => {
  test("origin still running: the result is steered into it, once", async () => {
    const world = await jobWorld();
    const turn = await runningTurn(world);
    const host = hostOf(world, turn);
    const { job, release } = await startGated(host);
    release();
    await host.idle();

    const stored = (await world.uow.jobs.get(job.id))!;
    expect(stored).toMatchObject({ delivery: SessionJobDelivery.Steered, deliveredTurnId: turn.id });
    const steers = await world.uow.requests.steers(world.session.id);
    expect(steers).toHaveLength(1);
    expect(steers[0]).toMatchObject({ kind: SessionRequestKind.Steer, idempotencyKey: `job:${job.id}`, state: SessionRequestState.Queued });
    expect(steers[0]?.content.content[0]).toMatchObject({ text: jobResultText(stored) });
    expect(steers[0]?.options["metadata"]).toMatchObject({ trigger: "job_result", job_id: job.id, origin_turn_id: turn.id });
    expect((await world.uow.turns.current(world.session.id))?.id).toBe(turn.id);
  });

  test("origin ended and last on its timeline: a continuation, a turn that says why and continues the origin", async () => {
    const world = await jobWorld("started", "all tests pass");
    const origin = await endedTurn(world, "run the tests");
    const host = hostOf(world, origin);
    const { job, release } = await startGated(host);
    release();
    await host.idle();

    const stored = (await world.uow.jobs.get(job.id))!;
    expect(stored.delivery).toBe(SessionJobDelivery.Continuation);
    const pending = (await world.uow.turns.get(stored.deliveredTurnId!))!;
    expect(pending).toMatchObject({ state: SessionTurnState.Pending, continuesTurnId: origin.id, depth: 2, trigger: TurnTrigger.JobResult, jobId: job.id });
    expect(pending.metadata).toEqual({
      trigger: "job_result",
      job_id: job.id,
      origin_turn_id: origin.id,
      origin_call_id: "call-1",
      continues_turn_id: origin.id,
    });
    expect(pending.request["metadata"]).toEqual(pending.metadata);
    expect(pending.externalRef).toBe(`job:${job.id}`);
    expect(textOf(pending)).toBe(jobResultText(stored));
    expect(textOf(pending)).toContain(`status="done">\nrun_tests succeeded\n212 passed`);

    const ran = await executeTurn(world.env, { turnId: pending.id, worker: "w2" });
    await world.uow.commit();
    expect(ran.turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(ran.turn.continuesTurnId).toBe(origin.id);
    const first = (await world.uow.messages.ofTurns([pending.id]))[0]!;
    expect(JSON.stringify(first.message.content)).toContain(`job=\\"${job.id}\\"`);
  });

  test("origin ended and later turns exist: a new turn with no link to the origin", async () => {
    const world = await jobWorld("one", "two", "and the job says");
    const origin = await endedTurn(world, "start the build");
    const later = await endedTurn(world, "something else");
    const host = hostOf(world, origin);
    const { job, release } = await startGated(host);
    release();
    await host.idle();

    const stored = (await world.uow.jobs.get(job.id))!;
    expect(stored.delivery).toBe(SessionJobDelivery.NewTurn);
    const pending = (await world.uow.turns.get(stored.deliveredTurnId!))!;
    expect(pending).toMatchObject({ state: SessionTurnState.Pending, continuesTurnId: null, depth: later.depth + 1, trigger: TurnTrigger.JobResult, jobId: job.id });
    expect(pending.metadata).toEqual({
      trigger: "job_result",
      job_id: job.id,
      origin_turn_id: origin.id,
      origin_call_id: "call-1",
    });
    const ran = await executeTurn(world.env, { turnId: pending.id });
    await world.uow.commit();
    expect(ran.turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(ran.turn.continuesTurnId).toBeNull();
  });

  test("a session that cannot take the message records delivery none, and nothing throws", async () => {
    const world = await jobWorld("done");
    const origin = await endedTurn(world, "go");
    const host = hostOf(world, origin);
    const { job, release } = await startGated(host);
    const session = (await world.uow.sessions.get(world.session.id))!;
    expect(await world.uow.sessions.move(session, SessionMoveKind.Close)).toBe(true);
    await world.uow.commit();
    release();
    await host.idle();
    const stored = (await world.uow.jobs.get(job.id))!;
    expect(stored).toMatchObject({ state: AiJobState.Succeeded, delivery: SessionJobDelivery.None });
    expect(stored.deliveredAt).not.toBeNull();
  });
});

describe("exactly once", () => {
  test("two deliverers on one unit: one delivers, the other is told it was claimed", async () => {
    const world = await jobWorld("a", "b");
    const origin = await endedTurn(world, "go");
    const job = await closedJob(world, origin);
    const results = await Promise.all([deliverJob(world.env, job), deliverJob(world.env, job)]);
    expect(results.filter((each) => each).length).toBe(1);
    const requests = await world.uow.requests.ofSession(world.session.id);
    expect(requests.filter((request) => request.idempotencyKey === `job:${job.id}`)).toHaveLength(1);
    expect(await deliverJob(world.env, job)).toBe(false);
  });

  test("two deliverers on two connections: still one delivery", async () => {
    const { env, other, world } = await twoConnections("a", "b");
    const origin = await endedTurn(world, "go");
    const job = await closedJob(world, origin);
    const second = { ...env, uow: other };
    const results = await Promise.all([deliverJob(env, job), deliverJob(second, job)]);
    expect(results.filter((each) => each).length).toBe(1);
    const requests = await world.uow.requests.ofSession(world.session.id);
    await world.uow.commit();
    expect(requests.filter((request) => request.idempotencyKey === `job:${job.id}`)).toHaveLength(1);
  });
});

describe("lost jobs", () => {
  test("a running job of a worker that is gone is marked lost and delivered as lost", async () => {
    const world = await jobWorld("started", "noted");
    const origin = await endedTurn(world, "go");
    const alive = await closedJob(world, origin, { state: AiJobState.Running, output: null, finishedAt: null, workerId: "w-alive" });
    const dead = await closedJob(world, origin, { state: AiJobState.Running, output: null, finishedAt: null, workerId: "w-dead" });

    const out = await recoverLostJobs(world.env, { workerGone: (id) => id === "w-dead" });

    expect(out.lost).toEqual([dead.id]);
    expect(out.delivered).toEqual([dead.id]);
    expect((await world.uow.jobs.get(alive.id))?.state).toBe(AiJobState.Running);
    const stored = (await world.uow.jobs.get(dead.id))!;
    expect(stored).toMatchObject({ state: AiJobState.Lost, delivery: SessionJobDelivery.Continuation });
    const turn = (await world.uow.turns.get(stored.deliveredTurnId!))!;
    expect(textOf(turn)).toContain(
      `job="${dead.id}" call="call-1" status="lost">\nrun_tests lost\nthe process that ran it stopped; whatever it had done stays done`,
    );
    expect(await recoverLostJobs(world.env, { workerGone: (id) => id === "w-dead" })).toMatchObject({ lost: [], delivered: [] });
  });

  test("the stale-turn sweep marks the jobs of the worker whose turn it closed", async () => {
    const world = await jobWorld("noted");
    const turn = await runningTurn(world);
    turn.claimedBy = "w-dead";
    await world.uow.turns.save(turn);
    const job = await closedJob(world, turn, { state: AiJobState.Running, output: null, finishedAt: null, workerId: "w-dead" });
    world.clock.advance(1000);

    const out = await recoverStaleTurns(world.env, { idleForSeconds: 60 });

    expect(out.recovered).toEqual([turn.id]);
    expect(out.lostJobs).toEqual([job.id]);
    expect((await world.uow.jobs.get(job.id))?.state).toBe(AiJobState.Lost);
  });
});

describe("cancel", () => {
  test("host.cancel aborts the work, ends the job canceled and delivers it; a second cancel is false", async () => {
    const world = await jobWorld();
    const turn = await runningTurn(world);
    const host = hostOf(world, turn);
    const { job } = await startGated(host);
    expect(await host.cancel(job.id, "not needed")).toBe(true);
    await host.idle();
    const stored = (await world.uow.jobs.get(job.id))!;
    expect(stored).toMatchObject({ state: AiJobState.Canceled, error: "not needed", delivery: SessionJobDelivery.Steered });
    expect(await host.cancel(job.id)).toBe(false);
    expect(await host.cancel("j_unknown")).toBe(false);
  });

  test("cancelJob by the owner aborts a job of this process", async () => {
    const world = await jobWorld();
    const turn = await runningTurn(world);
    const host = hostOf(world, turn);
    const { job } = await startGated(host);
    const out = await cancelJob(world.env, { caller: ann, jobId: job.id });
    expect(out.canceled).toBe(true);
    await host.idle();
    expect((await getJob(world.env, { caller: ann, jobId: job.id })).state).toBe(AiJobState.Canceled);
    expect(await cancelJob(world.env, { caller: ann, jobId: job.id })).toMatchObject({ canceled: false });
  });

  test("a job of another process is closed canceled, and the next sweep delivers it", async () => {
    const world = await jobWorld("started", "noted");
    const origin = await endedTurn(world, "go");
    const job = await closedJob(world, origin, { state: AiJobState.Running, output: null, finishedAt: null, workerId: "elsewhere" });
    const out = await cancelJob(world.env, { caller: ann, jobId: job.id });
    await world.uow.commit();
    expect(out).toMatchObject({ canceled: true, job: { state: AiJobState.Canceled } });
    const swept = await recoverLostJobs(world.env, { workerGone: () => false });
    expect(swept).toMatchObject({ lost: [], delivered: [job.id] });
  });
});

describe("a job outlives its turn", () => {
  test("cancelling the origin turn does not cancel the job, and its end is still delivered", async () => {
    const world = await jobWorld("noted");
    const turn = await runningTurn(world);
    const host = hostOf(world, turn);
    const { job, release } = await startGated(host);

    await requestCancel(world.env, { caller: ann, sessionId: world.session.id, reason: "stop" });
    await world.uow.commit();
    turn.endedAt = new Date();
    await sayCanceled(world.env, turn);
    expect(await world.uow.turns.move(turn, { kind: TurnEventKind.End, to: SessionTurnState.Canceled })).toBe(true);
    await world.uow.commit();
    expect((await world.uow.jobs.get(job.id))?.state).toBe(AiJobState.Running);

    release();
    await host.idle();
    const stored = (await world.uow.jobs.get(job.id))!;
    expect(stored).toMatchObject({ state: AiJobState.Succeeded, delivery: SessionJobDelivery.Continuation });
    const pending = (await world.uow.turns.get(stored.deliveredTurnId!))!;
    expect(pending.continuesTurnId).toBe(turn.id);
    const ran = await executeTurn(world.env, { turnId: pending.id });
    await world.uow.commit();
    expect(ran.turn.state).toBe(SessionTurnState.FinalAnswer);
  });
});

describe("reads and access", () => {
  test("the owner reads and lists; a stranger finds nothing", async () => {
    const world = await jobWorld();
    const turn = await runningTurn(world);
    const job = await closedJob(world, turn);
    const running = await closedJob(world, turn, { state: AiJobState.Running, output: null, finishedAt: null });

    expect((await getJob(world.env, { caller: ann, jobId: job.id })).id).toBe(job.id);
    expect((await listJobs(world.env, { caller: ann, sessionId: world.session.id })).map((each) => each.id).sort()).toEqual(
      [job.id, running.id].sort(),
    );
    expect(
      (await listJobs(world.env, { caller: ann, sessionId: world.session.id, states: [AiJobState.Running] })).map((each) => each.id),
    ).toEqual([running.id]);

    await expect(getJob(world.env, { caller: bob, jobId: job.id })).rejects.toMatchObject({ code: "job_not_found" });
    await expect(getJob(world.env, { caller: ann, jobId: "j_nothing" })).rejects.toMatchObject({ code: "job_not_found" });
    await expect(listJobs(world.env, { caller: bob, sessionId: world.session.id })).rejects.toMatchObject({
      code: "session_not_found",
    });
    await expect(cancelJob(world.env, { caller: bob, jobId: running.id })).rejects.toMatchObject({ code: "job_not_found" });
    expect((await world.uow.jobs.get(running.id))?.state).toBe(AiJobState.Running);
  });
});

test("running job counts separate children from ordinary jobs and exclude settled jobs", async () => {
  const world = await jobWorld();
  const turn = await runningTurn(world);
  await closedJob(world, turn);
  await closedJob(world, turn, { callId: "ordinary", state: AiJobState.Running, finishedAt: null });
  await closedJob(world, turn, { callId: "child", state: AiJobState.Running, finishedAt: null, childSessionId: world.session.id });
  const host = hostOf(world, turn);
  expect(await host.running()).toBe(2);
  expect(await host.running({ subAgents: true })).toBe(1);
});

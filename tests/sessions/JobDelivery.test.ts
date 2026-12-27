import { describe, expect, test } from "bun:test";

import { AiJobState, DELEGATE_BUDGET_MARK } from "@agent-harness/agent/tools/Jobs";
import { HookDispatcher, HookEvent, type HookPayload } from "@agent-harness/agent";
import { aiMessageText } from "@agent-harness/core/Messages";
import { HarnessId } from "@agent-harness/core";
import { afterTurnEnded } from "@agent-harness/sessions/services/QueueDrain";
import {
  DELIVERY_LEASE_SECONDS,
  JOB_BATCH_WINDOW_SECONDS,
  type SessionJob,
  SessionJobDelivery,
  SessionJobDeliveryState,
  SessionTurnState,
  TurnEventKind,
  newSessionJob,
  sessionJobDeliveryState,
} from "@agent-harness/sessions/records/index";
import { deliverJob, recoverLostJobs } from "@agent-harness/sessions/services/SessionJobs";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { START, seedSession } from "../db/support";
import { closedJob, endedTurn, jobWorld, runningTurn, textOf } from "./JobsSupport";

const D = SessionJobDeliveryState;
const base = newSessionJob({ sessionId: "s", turnId: "t", callId: "c", tool: "x", startedAt: START });
const at = (seconds: number): Date => new Date(START.getTime() + seconds * 1000);

const TABLE: readonly (readonly [string, number | null, SessionJobDelivery | null, number, SessionJobDeliveryState])[] = [
  ["nobody claimed it", null, null, 10, D.Undelivered],
  ["claimed a moment ago", 0, null, 10, D.Claimed],
  ["claimed, the lease runs out exactly now", 0, null, DELIVERY_LEASE_SECONDS, D.Undelivered],
  ["claimed, the claimer crashed: the lease lapsed", 0, null, DELIVERY_LEASE_SECONDS + 1, D.Undelivered],
  ["delivered, long ago", 0, SessionJobDelivery.Steered, 10 * DELIVERY_LEASE_SECONDS, D.Delivered],
  ["given up (none) is a record, not a retry", 0, SessionJobDelivery.None, DELIVERY_LEASE_SECONDS + 1, D.Delivered],
];

describe("the delivery of a job is one derived state", () => {
  test.each(TABLE)("%s", (_name, claimed, delivery, now, want) => {
    const job = { ...base, deliveredAt: claimed === null ? null : at(claimed), delivery };
    expect(sessionJobDeliveryState(job, at(now))).toBe(want);
  });
});

describe("a delivery that crashed between its claim and its record is retried", () => {
  test("the claim lapses with its lease, the sweep delivers the job once, and no one else can while the claim lives", async () => {
    const world = await jobWorld("noted", "again");
    const origin = await endedTurn(world, "go");
    const job = await closedJob(world, origin);
    expect(await world.uow.jobs.claimDelivery(job.id, world.clock.now())).toBe(true);
    await world.uow.commit();
    const crashed = (await world.uow.jobs.get(job.id))!;
    expect(crashed).toMatchObject({ delivery: null });
    expect(crashed.deliveredAt).not.toBeNull();
    await world.uow.commit();

    expect(await world.uow.jobs.undelivered({ at: world.clock.now() })).toHaveLength(0);
    expect(await deliverJob(world.env, job)).toBe(false);

    world.clock.advance(DELIVERY_LEASE_SECONDS + 1);
    expect((await world.uow.jobs.undelivered({ at: world.clock.now() })).map((each) => each.id)).toEqual([job.id]);
    const swept = await recoverLostJobs(world.env, { workerGone: () => false });
    expect(swept.delivered).toEqual([job.id]);
    const stored = (await world.uow.jobs.get(job.id))!;
    await world.uow.commit();
    expect(stored.delivery).not.toBeNull();
    const requests = await world.uow.requests.ofSession(world.session.id);
    await world.uow.commit();
    expect(requests.filter((request) => request.idempotencyKey === `job:${job.id}`)).toHaveLength(1);

    world.clock.advance(10 * DELIVERY_LEASE_SECONDS);
    expect(await world.uow.jobs.claimDelivery(job.id, world.clock.now())).toBe(false);
    expect(await world.uow.jobs.undelivered({ at: world.clock.now() })).toHaveLength(0);
    await world.uow.commit();
  });

  test("a job that is still running is never claimed", async () => {
    const world = await jobWorld("noted");
    const origin = await endedTurn(world, "go");
    const job = await closedJob(world, origin, { state: AiJobState.Running, output: null, finishedAt: null });
    expect(await world.uow.jobs.claimDelivery(job.id, world.clock.now())).toBe(false);
    await world.uow.commit();
  });
});

describe("a delivery that made a pending turn tells the host to run it", () => {
  test("a transient failure leaves the result recoverable after the lease", async () => {
    const world = await jobWorld("noted");
    const origin = await endedTurn(world, "go");
    const job = await closedJob(world, origin);
    const env = createSessionEnv({ ...world.env, delegateLifecycle: {
      prepare: async () => null,
      resultNotes: async () => { throw new Error("temporary result lookup failure"); },
    } });
    expect(await deliverJob(env, job)).toBe(false);
    world.clock.advance(DELIVERY_LEASE_SECONDS + 1);
    expect(await deliverJob(world.env, job)).toBe(true);
    const stored = await world.uow.jobs.get(job.id);
    expect(stored?.delivery).toBe(SessionJobDelivery.Continuation);
    await world.uow.commit();
  });

  test.each([
    [HarnessId.Antigravity, SessionJobDelivery.Steered],
    [HarnessId.Codex, SessionJobDelivery.Steered],
    [HarnessId.ClaudeCode, SessionJobDelivery.NewTurn],
  ] as const)("a busy %s parent drains a result left unread when it finishes", async (harness, delivery) => {
    const world = await jobWorld("noted");
    const origin = await runningTurn(world);
    origin.harness = harness;
    await world.uow.turns.save(origin);
    await world.uow.commit();
    const job = await closedJob(world, origin);
    expect(await deliverJob(world.env, job)).toBe(true);
    const stored = await world.uow.jobs.get(job.id);
    expect(stored?.delivery).toBe(delivery);
    expect(stored?.deliveredTurnId).toBe(delivery === SessionJobDelivery.Steered ? origin.id : null);
    origin.endedAt = world.clock.now();
    expect(await world.uow.turns.move(origin, { kind: TurnEventKind.End, to: SessionTurnState.FinalAnswer })).toBe(true);
    const next = await afterTurnEnded(world.env, world.session.id);
    expect(next && textOf(next)).toContain(`job="${job.id}"`);
    await world.uow.commit();
  });

  test("an idle parent: the delivered turn id is told once, after the delivery is recorded", async () => {
    const world = await jobWorld("noted");
    const origin = await endedTurn(world, "go");
    const { session: child } = await seedSession(world.uow, { parentSessionId: world.session.id });
    const job = await closedJob(world, origin, { childSessionId: child.id });
    const hooks = new HookDispatcher();
    const seen: HookPayload[] = [];
    hooks.register({ id: "see_end", event: HookEvent.SubagentEnd, handler: (payload) => void seen.push(payload) });
    const told: string[] = [];
    const env = createSessionEnv({ ...world.env, hooks, onTurnPending: (turnId) => void told.push(turnId) });
    expect(await deliverJob(env, job)).toBe(true);
    const stored = (await world.uow.jobs.get(job.id))!;
    await world.uow.commit();
    expect(stored.delivery).toBe(SessionJobDelivery.Continuation);
    expect(told).toEqual([stored.deliveredTurnId!]);
    expect(await deliverJob(env, job)).toBe(false);
    await hooks.idle(null, 2000);
    expect(seen).toMatchObject([{ session_id: world.session.id, child_session_id: child.id, job_id: job.id, status: AiJobState.Succeeded }]);
  });

  test("a running parent: the result is steered in and nothing is told", async () => {
    const world = await jobWorld("noted");
    const origin = await runningTurn(world);
    const job = await closedJob(world, origin);
    const told: string[] = [];
    const env = createSessionEnv({ ...world.env, onTurnPending: (turnId) => void told.push(turnId) });
    expect(await deliverJob(env, job)).toBe(true);
    expect((await world.uow.jobs.get(job.id))!.delivery).toBe(SessionJobDelivery.Steered);
    await world.uow.commit();
    expect(told).toEqual([]);
  });
});

const blocks = (text: string): number => text.split("<delegate_result").length - 1;

const OUTCOMES: readonly (readonly [string, Partial<SessionJob>])[] = [
  ["done", {}],
  ["failed", { state: AiJobState.Failed, output: null, error: "it broke" }],
  ["stopped", { state: AiJobState.Canceled, output: null, error: "not needed" }],
  ["budget", { state: AiJobState.Failed, output: null, error: `the delegate ${DELEGATE_BUDGET_MARK} steps` }],
];

describe("every outcome is delivered once, as one result block", () => {
  test.each(OUTCOMES)("%s: an idle parent gets one new turn", async (status, init) => {
    const world = await jobWorld("noted");
    const origin = await endedTurn(world, "go");
    const job = await closedJob(world, origin, init);
    const told: string[] = [];
    const env = createSessionEnv({ ...world.env, onTurnPending: (turnId) => void told.push(turnId) });
    expect(await deliverJob(env, job)).toBe(true);
    const stored = (await world.uow.jobs.get(job.id))!;
    const turn = (await world.uow.turns.get(stored.deliveredTurnId!))!;
    await world.uow.commit();
    expect(told).toEqual([turn.id]);
    expect(blocks(textOf(turn))).toBe(1);
    expect(textOf(turn)).toContain(`status="${status}"`);
  });

  test.each(OUTCOMES)("%s: a running parent, whose turn is not the origin, is steered into it", async (status, init) => {
    const world = await jobWorld("noted");
    const origin = await endedTurn(world, "go");
    const running = await runningTurn(world, origin.depth + 1);
    const job = await closedJob(world, origin, init);
    expect(await deliverJob(world.env, job)).toBe(true);
    const stored = (await world.uow.jobs.get(job.id))!;
    const request = await world.uow.requests.byKey(world.session.id, `job:${job.id}`);
    await world.uow.commit();
    expect(stored).toMatchObject({ delivery: SessionJobDelivery.Steered, deliveredTurnId: running.id });
    expect(blocks(aiMessageText(request!.content))).toBe(1);
    expect(aiMessageText(request!.content)).toContain(`status="${status}"`);
  });
});

describe("results that finish together make one turn", () => {
  test("three jobs inside the window: one turn with three blocks and three recorded deliveries", async () => {
    const world = await jobWorld("noted");
    const origin = await endedTurn(world, "go");
    const jobs = [await closedJob(world, origin), await closedJob(world, origin), await closedJob(world, origin)];
    for (const job of jobs) {
      expect(await deliverJob(world.env, job)).toBe(true);
      world.clock.advance(JOB_BATCH_WINDOW_SECONDS / 4);
    }
    const stored = await Promise.all(jobs.map(async (job) => (await world.uow.jobs.get(job.id))!));
    const turn = (await world.uow.turns.get(stored[0]!.deliveredTurnId!))!;
    await world.uow.commit();
    expect(new Set(stored.map((job) => job.deliveredTurnId)).size).toBe(1);
    expect(stored.every((job) => job.delivery === SessionJobDelivery.Continuation)).toBe(true);
    expect(blocks(textOf(turn))).toBe(3);
    for (const job of jobs) {
      expect(textOf(turn)).toContain(`job="${job.id}"`);
    }
  });

  test("a pending result turn fills once and the overflow stays queued", async () => {
    const world = await jobWorld("noted");
    const origin = await endedTurn(world, "go");
    for (let i = 0; i < 4; i++) {
      await deliverJob(world.env, await closedJob(world, origin, { childSessionId: "child-" + i, callId: "call-" + i, output: " a".repeat(2000) }));
    }
    const turn = await world.uow.turns.current(world.session.id);
    expect(blocks(textOf(turn!))).toBe(2);
    expect(await world.uow.requests.queued(world.session.id)).toHaveLength(2);
    await world.uow.commit();
  });

  test("a job that finishes after the window is a separate turn, queued behind the first", async () => {
    const world = await jobWorld("noted");
    const origin = await endedTurn(world, "go");
    const first = await closedJob(world, origin);
    const second = await closedJob(world, origin);
    expect(await deliverJob(world.env, first)).toBe(true);
    world.clock.advance(JOB_BATCH_WINDOW_SECONDS + 1);
    expect(await deliverJob(world.env, second)).toBe(true);
    const one = (await world.uow.jobs.get(first.id))!;
    const turn = (await world.uow.turns.get(one.deliveredTurnId!))!;
    const queued = await world.uow.requests.queued(world.session.id);
    await world.uow.commit();
    expect(blocks(textOf(turn))).toBe(1);
    expect(queued.map((request) => request.idempotencyKey)).toEqual([`job:${second.id}`]);
  });

  test("a delivered job preserves origin reasoning when the session has no model label, and defers to session labels when present", async () => {
    const unlabelled = await jobWorld("noted");
    const origin = await endedTurn(unlabelled, "go");
    origin.model = "openrouter:openai/gpt-6-luna";
    origin.snapshot = { ...origin.snapshot, settings: { generation: { text: { model: "openrouter:openai/gpt-6-luna", reasoning: "medium" } } } };
    await unlabelled.uow.turns.save(origin);
    const job1 = await closedJob(unlabelled, origin);
    expect(await deliverJob(unlabelled.env, job1)).toBe(true);
    const delivered1 = (await unlabelled.uow.turns.get((await unlabelled.uow.jobs.get(job1.id))!.deliveredTurnId!))!;
    await unlabelled.uow.commit();
    expect(delivered1.request["settings"]).toMatchObject({ generation: { text: { model: "openrouter:openai/gpt-6-luna", reasoning: "medium" } } });

    const labelled = await jobWorld("noted");
    labelled.session.labels = { model: "openrouter:openai/gpt-6-luna", reasoning: "high" };
    await labelled.uow.sessions.save(labelled.session);
    const origin2 = await endedTurn(labelled, "go");
    origin2.model = "openrouter:openai/gpt-6-luna";
    await labelled.uow.turns.save(origin2);
    const job2 = await closedJob(labelled, origin2);
    expect(await deliverJob(labelled.env, job2)).toBe(true);
    const delivered2 = (await labelled.uow.turns.get((await labelled.uow.jobs.get(job2.id))!.deliveredTurnId!))!;
    await labelled.uow.commit();
    expect(delivered2.request["settings"]).toBeUndefined();
  });
});

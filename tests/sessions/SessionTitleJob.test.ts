import { describe, expect, test } from "bun:test";

import { AiAgent } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationDecidedBy, OperationTrigger } from "@agent-harness/core/operations/Run";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { graphKind } from "@agent-harness/sessions/graphs/Kinds";
import "@agent-harness/sessions/graphs/index";
import { SessionTurnState, newSessionType, newSessionTypeSettings } from "@agent-harness/sessions/records/index";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { runSessionOperation } from "@agent-harness/sessions/services/SessionOperationRuns";
import { deleteSession } from "@agent-harness/sessions/services/Sessions";
import {
  TitleJobEventKind,
  TitleJobState,
  TitleJobs,
  cancelTitleJobsOf,
  nextTitleJob,
  runTitleJob,
} from "@agent-harness/sessions/services/SessionTitleJob";
import type { TitleJobInput } from "@agent-harness/sessions/services/SessionTitleJob";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";

const ann = AiCallerSchema.parse({ id: "ann" });
const { Idle, Pending, Running, Done, Failed, Abandoned } = TitleJobState;
const { TurnStarted, Taken, Returned, Threw, Abandon } = TitleJobEventKind;

describe("the title job state machine", () => {
  test.each([
    [Idle, TurnStarted, Pending],
    [Pending, Taken, Running],
    [Running, Returned, Done],
    [Running, Threw, Failed],
    [Failed, TurnStarted, Pending],
    [Abandoned, TurnStarted, Pending],
    [Done, TurnStarted, Pending],
    [Pending, Abandon, Abandoned],
    [Running, Abandon, Abandoned],
    [Pending, TurnStarted, Pending],
    [Running, TurnStarted, Running],
    [Idle, Taken, Idle],
    [Idle, Returned, Idle],
    [Idle, Threw, Idle],
    [Idle, Abandon, Idle],
  ] as const)("%s + %s -> %s", (from, event, to) => {
    expect(nextTitleJob(from, event)).toBe(to);
  });

  test("every pair of state and event is handled", () => {
    for (const state of Object.values(TitleJobState)) {
      for (const event of Object.values(TitleJobEventKind)) {
        expect(Object.values(TitleJobState)).toContain(nextTitleJob(state, event));
      }
    }
  });
});

class TitleModel extends ScriptedGenerator {
  failTitle = false;
  titleReply = "Lisbon Trip";
  onTitleCall: () => Promise<void> | void = () => undefined;
  onTurnCall: () => Promise<void> | void = () => undefined;

  override async generate(request: ChatRequest) {
    this.requests.push(request);
    this.calls += 1;
    const isTitle = JSON.stringify(request).includes("You name conversations");
    if (!isTitle) {
      await this.onTurnCall();
      return answer("Here is your itinerary.");
    }
    await this.onTitleCall();
    if (this.failTitle) {
      throw new Error("the title model timed out");
    }
    return answer(JSON.stringify({ title: this.titleReply }));
  }

  override async *stream(request: ChatRequest) {
    yield await this.generate(request);
  }
}

async function world() {
  const made = fresh();
  const config = { operations: { title: { enabled: true } } };
  await made.uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  await made.uow.sessionTypes.addSettings(
    newSessionTypeSettings({ sessionType: "chat", version: 1, config: config as never, runtime: { graph: "chat", harness: null } }),
  );
  const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  await made.uow.commit();
  const model = new TitleModel();
  const starts: TitleJobInput[] = [];
  const agents = new StaticAgentSource(
    (_session, sessionConfig, commit) =>
      new AiAgent("agent", { model: "test:m", client: model, commit, clock: made.clock, graph: graphKind("chat")?.graphFor?.(sessionConfig) ?? null }),
  );
  const env = createSessionEnv({ uow: made.uow, clock: made.clock, agents, heartbeatSeconds: 0, startTitle: (input) => starts.push(input) });
  const jobs = new TitleJobs();
  const say = async (message = "Plan a weekend trip to Lisbon.") => await generate(env, { caller: ann, sessionId: seeded.session.id, message });
  const unit = async <T>(work: (env: SessionEnv) => Promise<T>): Promise<T> => await work(env);
  const job = async (over: Partial<TitleJobInput> = {}) => await runTitleJob(unit, { ...starts[0]!, jobs, ...over });
  const sessionTitle = async () => (await made.uow.sessions.get(seeded.session.id))?.title ?? null;
  return { ...made, ...seeded, model, starts, env, jobs, say, unit, job, sessionTitle };
}

describe("parallel session title job", () => {
  test("starts at turn start, finishes the turn without waiting for the title model, and keeps the provisional first-sentence title until the job runs", async () => {
    const w = await world();
    let startedBeforeTurnCall = false;
    w.model.onTurnCall = () => {
      startedBeforeTurnCall = w.starts.length === 1;
    };
    const out = await w.say("Plan a weekend trip to Lisbon. Include pasteis de nata.");

    expect(startedBeforeTurnCall).toBe(true);
    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(w.starts).toHaveLength(1);
    expect(await w.sessionTitle()).toBe("Plan a weekend trip to Lisbon");

    w.jobs.dispatch(w.session.id, TurnStarted);
    expect(await w.job()).toBe(Done);
    expect(await w.sessionTitle()).toBe("Lisbon Trip");

    const runs = await w.uow.operationRuns.list({ sessionId: w.session.id, operation: OPERATIONS["title.generate"].id, limit: 10 });
    expect(runs.some((run) => run.trigger === OperationTrigger.Alongside)).toBe(true);
  });

  test("holds 0 open units while the title model runs", async () => {
    const w = await world();
    await w.say();
    w.jobs.dispatch(w.session.id, TurnStarted);
    let open = 0;
    const openDuringTitle: number[] = [];
    w.model.onTitleCall = () => void openDuringTitle.push(open);
    const counted = async <T>(work: (env: SessionEnv) => Promise<T>): Promise<T> => {
      open += 1;
      try {
        return await work(w.env);
      } finally {
        open -= 1;
      }
    };

    expect(await runTitleJob(counted, { ...w.starts[0]!, jobs: w.jobs })).toBe(Done);
    expect(openDuringTitle).toEqual([0]);
    expect(await w.sessionTitle()).toBe("Lisbon Trip");
  });

  test("a manual rename while the title model is in flight wins and is never overwritten", async () => {
    const w = await world();
    await w.say();
    w.jobs.dispatch(w.session.id, TurnStarted);
    w.model.onTitleCall = async () => {
      await runSessionOperation(w.env, {
        caller: ann,
        sessionId: w.session.id,
        operation: OPERATIONS["title.generate"].id,
        input: { title: "My Custom Title" },
      });
    };

    expect(await w.job()).toBe(Done);
    const saved = (await w.uow.sessions.get(w.session.id))!;
    expect(saved.title).toBe("My Custom Title");
    const winningRun = await w.uow.operationRuns.get(saved.titleRunId!);
    expect(winningRun?.decidedBy).toBe(OperationDecidedBy.Person);
  });

  test("abandoning or deleting the session while pending or running writes no title", async () => {
    const w = await world();
    await w.say();
    w.jobs.dispatch(w.session.id, TurnStarted);
    w.model.onTitleCall = () => cancelTitleJobsOf(w.session.id, w.jobs);

    expect(await w.job()).toBe(Abandoned);
    expect(await w.sessionTitle()).toBe("Plan a weekend trip to Lisbon");

    const w2 = await world();
    await w2.say();
    w2.jobs.dispatch(w2.session.id, TurnStarted);
    await deleteSession(w2.env, { caller: ann, sessionId: w2.session.id });
    cancelTitleJobsOf(w2.session.id, w2.jobs);
    expect(await w2.job()).toBe(Abandoned);
  });
});

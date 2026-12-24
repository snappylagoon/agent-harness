import { describe, expect, test } from "bun:test";

import { AiAgent } from "@agent-harness/agent";
import { MEMORY_TIMING } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { OperationTrigger } from "@agent-harness/core/operations/Run";
import { graphKind } from "@agent-harness/sessions/graphs/Kinds";
import "@agent-harness/sessions/graphs/index";
import { SessionTurnState, newSessionType, newSessionTypeSettings } from "@agent-harness/sessions/records/index";
import {
  FactsJobEventKind,
  FactsJobState,
  FactsJobs,
  cancelFactsJobsOf,
  nextFactsJob,
  runFactsJob,
} from "@agent-harness/sessions/services/SessionFactsJob";
import type { FactsJobInput } from "@agent-harness/sessions/services/SessionFactsJob";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { deleteSession } from "@agent-harness/sessions/services/Sessions";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";

const ann = AiCallerSchema.parse({ id: "ann" });
const { Idle, Pending, Running, Stored, Failed, Abandoned } = FactsJobState;
const { TurnSaved, Taken, Returned, Threw, Abandon, NewTurn } = FactsJobEventKind;

describe("the facts job state machine", () => {
  test.each([
    [Idle, TurnSaved, Pending],
    [Pending, Taken, Running],
    [Running, Returned, Stored],
    [Running, Threw, Failed],
    [Pending, Abandon, Abandoned],
    [Running, Abandon, Abandoned],
    [Pending, NewTurn, Pending],
    // stale or duplicate pairs leave the state unchanged
    [Pending, TurnSaved, Pending],
    [Running, TurnSaved, Running],
    [Idle, Taken, Idle],
    [Running, Taken, Running],
    [Idle, Returned, Idle],
    [Pending, Returned, Pending],
    [Idle, Threw, Idle],
    [Pending, Threw, Pending],
    [Idle, Abandon, Idle],
    [Stored, Abandon, Stored],
    [Failed, Abandon, Failed],
    [Abandoned, Abandon, Abandoned],
    [Abandoned, Returned, Abandoned],
    [Abandoned, Threw, Abandoned],
    [Abandoned, Taken, Abandoned],
    [Stored, Threw, Stored],
    [Failed, Returned, Failed],
    [Idle, NewTurn, Idle],
    [Running, NewTurn, Running],
    [Stored, NewTurn, Stored],
  ] as const)("%s + %s -> %s", (from, event, to) => {
    expect(nextFactsJob(from, event)).toBe(to);
  });

  test("every pair of state and event is handled", () => {
    for (const state of Object.values(FactsJobState)) {
      for (const event of Object.values(FactsJobEventKind)) {
        expect(Object.values(FactsJobState)).toContain(nextFactsJob(state, event));
      }
    }
  });
});

const FACTS = (id: string) => answer(JSON.stringify({ facts: [{ kind: "fact", text: "Ann deploys on Fridays", from_messages: [id] }] }));

/** Answers the turn from a script, and the extraction (the request that holds a conversation) with a fact about the first message. */
class Model extends ScriptedGenerator {
  failExtraction = false;
  onExtraction: () => Promise<void> | void = () => undefined;

  private async reply(request: ChatRequest) {
    if (!JSON.stringify(request).includes("<conversation>")) {
      return answer("done");
    }
    await this.onExtraction();
    if (this.failExtraction) {
      throw new Error("the model went away");
    }
    const id = /\[([^\]\s]+)\] user:/.exec(JSON.stringify(request).replaceAll("\\n", "\n"))?.[1] ?? "";
    return FACTS(id);
  }

  override async generate(request: ChatRequest) {
    this.requests.push(request);
    this.calls += 1;
    return await this.reply(request);
  }

  override async *stream(request: ChatRequest) {
    yield await this.generate(request);
  }
}

async function world(timing: string = MEMORY_TIMING.AfterTurn) {
  const made = fresh();
  const config = { operations: { memory: { enabled: true, options: { timing } } } };
  await made.uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  await made.uow.sessionTypes.addSettings(
    newSessionTypeSettings({ sessionType: "chat", version: 1, config: config as never, runtime: { graph: "chat", harness: null } }),
  );
  const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  await made.uow.commit();
  const model = new Model();
  const starts: FactsJobInput[] = [];
  const agents = new StaticAgentSource(
    (_session, sessionConfig, commit) => new AiAgent("agent", { model: "test:m", client: model, commit, clock: made.clock, graph: graphKind("chat")?.graphFor?.(sessionConfig) ?? null }),
  );
  const env = createSessionEnv({ uow: made.uow, clock: made.clock, agents, heartbeatSeconds: 0, startFacts: (input) => starts.push(input) });
  const jobs = new FactsJobs();
  const seen: string[] = [];
  jobs.observe((change) => void seen.push(`${change.from}>${change.to}`));
  const say = async () => await generate(env, { caller: ann, sessionId: seeded.session.id, message: "I deploy on Fridays" });
  const turnOf = async (id: string) => (await made.uow.turns.get(id))!;
  const facts = async () => (await made.uow.memories.ofSession(seeded.session.id)).map((fact) => fact.statement);
  const job = async (over: Partial<FactsJobInput> = {}) => await runFactsJob(unit(env), { ...starts[0]!, jobs, ...over });
  return { ...made, ...seeded, model, starts, env, jobs, seen, say, turnOf, facts, job };
}

const unit = (env: SessionEnv) => async <T>(work: (env: SessionEnv) => Promise<T>): Promise<T> => await work(env);

describe("facts after the turn", () => {
  test("the turn ends as final_answer with no facts yet, and one job is handed to the host", async () => {
    const w = await world();
    const out = await w.say();
    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(w.starts.map((start) => start.turnId)).toEqual([out.turn.id]);
    expect(await w.facts()).toEqual([]);
  });

  test("the job stores the fact once, and the state goes pending, running, stored", async () => {
    const w = await world();
    await w.say();
    w.jobs.dispatch(w.session.id, w.starts[0]!.turnId, TurnSaved);
    expect(await w.job()).toBe(Stored);
    expect(await w.facts()).toEqual(["Ann deploys on Fridays"]);
    expect(w.seen).toEqual(["idle>pending", "pending>running", "running>stored"]);
  });

  test("a failing extraction leaves the turn final_answer and the job failed", async () => {
    const w = await world();
    const out = await w.say();
    w.model.failExtraction = true;
    w.jobs.dispatch(w.session.id, out.turn.id, TurnSaved);
    expect(await w.job()).toBe(Failed);
    expect((await w.turnOf(out.turn.id)).state).toBe(SessionTurnState.FinalAnswer);
    expect(await w.facts()).toEqual([]);
  });

  test("the turn's duration and end stop at the answer: the operation adds nothing", async () => {
    const w = await world();
    const out = await w.say();
    const before = await w.turnOf(out.turn.id);
    w.model.onExtraction = () => void w.clock.advance(60_000);
    w.jobs.dispatch(w.session.id, out.turn.id, TurnSaved);
    await w.job();
    const after = await w.turnOf(out.turn.id);
    expect(after.endedAt).toEqual(before.endedAt);
    expect(after.durationMs).toBe(before.durationMs);
  });

  test("no unit is open while the model runs: a slow call must not hold the database connection", async () => {
    const w = await world();
    const out = await w.say();
    w.jobs.dispatch(w.session.id, out.turn.id, TurnSaved);
    let open = 0;
    const counted = async <T>(work: (env: SessionEnv) => Promise<T>): Promise<T> => {
      open += 1;
      try {
        return await work(w.env);
      } finally {
        open -= 1;
      }
    };
    const openDuringModel: number[] = [];
    w.model.onExtraction = () => void openDuringModel.push(open);
    expect(await runFactsJob(counted, { ...w.starts[0]!, jobs: w.jobs })).toBe(Stored);
    expect(openDuringModel).toEqual([0]);
    expect(await w.facts()).toEqual(["Ann deploys on Fridays"]);
  });

  test("the operation run rows keep the turn id and the afterwards trigger", async () => {
    const w = await world();
    const out = await w.say();
    w.jobs.dispatch(w.session.id, out.turn.id, TurnSaved);
    await w.job();
    const runs = await w.uow.operationRuns.list({ sessionId: w.session.id, operation: "memory.extract", limit: 5 });
    expect(runs.map((run) => [run.turnId, run.trigger])).toEqual([[out.turn.id, OperationTrigger.Afterwards]]);
  });
});

describe("abandoning the job", () => {
  const stops = {
    "pending: the session is deleted": async (w: Awaited<ReturnType<typeof world>>) => {
      w.jobs.dispatch(w.session.id, w.starts[0]!.turnId, TurnSaved);
      await deleteSession(w.env, { caller: ann, sessionId: w.session.id });
      cancelFactsJobsOf(w.session.id, w.jobs);
    },
    "pending: the jobs of the session are cancelled": async (w: Awaited<ReturnType<typeof world>>) => {
      w.jobs.dispatch(w.session.id, w.starts[0]!.turnId, TurnSaved);
      cancelFactsJobsOf(w.session.id, w.jobs);
    },
  };
  test.each(Object.keys(stops) as (keyof typeof stops)[])("%s: nothing is written and no error is thrown", async (name) => {
    const w = await world();
    await w.say();
    await stops[name](w);
    expect(await w.job()).toBe(Abandoned);
    expect(await w.facts()).toEqual([]);
  });

  test("running: a cancel while the model works writes no facts", async () => {
    const w = await world();
    const out = await w.say();
    w.jobs.dispatch(w.session.id, out.turn.id, TurnSaved);
    w.model.onExtraction = () => cancelFactsJobsOf(w.session.id, w.jobs);
    expect(await w.job()).toBe(Abandoned);
    expect(await w.facts()).toEqual([]);
    expect(w.seen).toEqual(["idle>pending", "pending>running", "running>abandoned", "idle>idle"]);
  });
});

describe("timing in_turn", () => {
  test("the facts exist when the turn closes and no job starts", async () => {
    const w = await world(MEMORY_TIMING.InTurn);
    await w.say();
    expect(w.starts).toEqual([]);
    expect(await w.facts()).toEqual(["Ann deploys on Fridays"]);
  });
});

describe("turn summaries and facts together after the turn", () => {
  class ParallelPostTurnModel extends ScriptedGenerator {
    inFlight = 0;
    peakInFlight = 0;
    openDuringCalls: number[] = [];
    readOpen: () => number = () => 0;

    override async generate(request: ChatRequest) {
      this.requests.push(request);
      this.calls += 1;
      const body = JSON.stringify(request);
      const isFacts = body.includes("statements worth keeping");
      const isTurnSummary = body.includes("record of one turn of a conversation");
      if (!isFacts && !isTurnSummary) {
        return answer("done");
      }
      this.inFlight += 1;
      this.peakInFlight = Math.max(this.peakInFlight, this.inFlight);
      this.openDuringCalls.push(this.readOpen());
      await new Promise((resolve) => setTimeout(resolve, 15));
      this.inFlight -= 1;
      if (isFacts) {
        const id = /\[([^\]\s]+)\] user:/.exec(body.replaceAll("\\n", "\n"))?.[1] ?? "";
        return FACTS(id);
      }
      return answer(JSON.stringify({ summary: "Ann noted that deploys happen on Fridays." }));
    }

    override async *stream(request: ChatRequest) {
      yield await this.generate(request);
    }
  }

  test("turn finishes as final_answer before turn summary or memory extraction run, then both run in parallel with 0 units open", async () => {
    const made = fresh();
    const config = {
      operations: {
        memory: { enabled: true },
        summaries: { operations: { turn: { enabled: true } } },
      },
    };
    await made.uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
    await made.uow.sessionTypes.addSettings(
      newSessionTypeSettings({ sessionType: "chat", version: 1, config: config as never, runtime: { graph: "chat", harness: null } }),
    );
    const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
    await made.uow.commit();
    const model = new ParallelPostTurnModel();
    const starts: FactsJobInput[] = [];
    const agents = new StaticAgentSource(
      (_session, sessionConfig, commit) =>
        new AiAgent("agent", { model: "test:m", client: model, commit, clock: made.clock, graph: graphKind("chat")?.graphFor?.(sessionConfig) ?? null }),
    );
    const env = createSessionEnv({ uow: made.uow, clock: made.clock, agents, heartbeatSeconds: 0, startFacts: (input) => starts.push(input) });
    const out = await generate(env, { caller: ann, sessionId: seeded.session.id, message: "I deploy on Fridays" });

    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(starts).toHaveLength(1);
    expect(await made.uow.memories.ofSession(seeded.session.id)).toEqual([]);
    expect(await made.uow.summaries.turnSummary(out.turn.id, seeded.timeline.id)).toBeNull();

    const jobs = new FactsJobs();
    jobs.dispatch(seeded.session.id, out.turn.id, TurnSaved);
    let open = 0;
    model.readOpen = () => open;
    const counted = async <T>(work: (env: SessionEnv) => Promise<T>): Promise<T> => {
      open += 1;
      try {
        return await work(env);
      } finally {
        open -= 1;
      }
    };

    expect(await runFactsJob(counted, { ...starts[0]!, jobs })).toBe(Stored);
    expect(model.peakInFlight).toBe(2);
    expect(model.openDuringCalls).toEqual([0, 0]);
    expect((await made.uow.memories.ofSession(seeded.session.id)).map((fact) => fact.statement)).toEqual(["Ann deploys on Fridays"]);
    expect((await made.uow.summaries.turnSummary(out.turn.id, seeded.timeline.id))?.content).toBe("Ann noted that deploys happen on Fridays.");
  });

  test("reads go through the read unit, and the store is one write unit with one commit for every run", async () => {
    const made = fresh();
    const config = { operations: { memory: { enabled: true }, summaries: { operations: { turn: { enabled: true } } } } };
    await made.uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
    await made.uow.sessionTypes.addSettings(
      newSessionTypeSettings({ sessionType: "chat", version: 1, config: config as never, runtime: { graph: "chat", harness: null } }),
    );
    const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
    await made.uow.commit();
    const model = new ParallelPostTurnModel();
    const starts: FactsJobInput[] = [];
    const agents = new StaticAgentSource(
      (_session, sessionConfig, commit) =>
        new AiAgent("agent", { model: "test:m", client: model, commit, clock: made.clock, graph: graphKind("chat")?.graphFor?.(sessionConfig) ?? null }),
    );
    const env = createSessionEnv({ uow: made.uow, clock: made.clock, agents, heartbeatSeconds: 0, startFacts: (input) => starts.push(input) });
    const out = await generate(env, { caller: ann, sessionId: seeded.session.id, message: "I deploy on Fridays" });
    const jobs = new FactsJobs();
    jobs.dispatch(seeded.session.id, out.turn.id, TurnSaved);
    const entered = { read: 0, write: 0 };
    const spy = (kind: "read" | "write") => async <T>(work: (env: SessionEnv) => Promise<T>): Promise<T> => {
      entered[kind] += 1;
      return await work(counted);
    };
    let commits = 0;
    const counting = new Proxy(env.uow, {
      get: (target, key) => (key === "commit" ? async () => (commits += 1, await target.commit()) : Reflect.get(target, key)),
    });
    const counted: SessionEnv = { ...env, uow: counting };
    expect(await runFactsJob(spy("write"), { ...starts[0]!, jobs }, spy("read"))).toBe(Stored);
    expect((await made.uow.operationRuns.list({ sessionId: seeded.session.id, limit: 10 })).length).toBeGreaterThanOrEqual(2);
    expect(entered.write).toBe(1);
    expect(entered.read).toBeGreaterThanOrEqual(1);
    expect(commits).toBe(1);
  });
});

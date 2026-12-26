import { describe, expect, test } from "bun:test";

import { AiGraphEnteredEvent, AiTurnEndedEvent } from "@agent-harness/agent/events/Kinds";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { SessionJournal } from "@agent-harness/sessions/Journal";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { SessionActivity } from "@agent-harness/core";
import { newProject, newSessionJob, newSessionProject, SessionTurnState, type Session } from "@agent-harness/sessions";
import { createSessionEnv, readSessionActivity } from "@agent-harness/sessions/services";
import { fresh, seedSession, seedTurn, START } from "../db/support";

type Name = "root" | "child" | "grandchild";

type Work = {
  readonly turn?: Partial<Record<Name, SessionTurnState>>;
  readonly job?: Name;
  readonly process?: Name;
  readonly caller?: string;
};

type Expected = Partial<Record<Name, SessionActivity>>;

const { Turn, Background } = SessionActivity;
const LONG_AGO = new Date(START.getTime() - 30 * 24 * 3_600_000);

/** A chat with a sub-agent and its sub-agent; only the root is bound to a project unless `bound` says otherwise. */
async function read(work: Work, bound: Partial<Record<Name, string>> = { root: "p_root" }) {
  const { uow, clock } = fresh();
  const sessions = {} as Record<Name, Session>;
  let parent: Session | null = null;
  for (const name of ["root", "child", "grandchild"] as const) {
    const made = await seedSession(uow, { parentSessionId: parent?.id ?? null });
    sessions[name] = parent = made.session;
    const state = work.turn?.[name];
    await seedTurn(uow, made.session, made.timeline, 1, { state: SessionTurnState.FinalAnswer });
    if (state !== undefined) await seedTurn(uow, made.session, made.timeline, 2, { state, startedAt: LONG_AGO, lastEventAt: LONG_AGO });
  }
  for (const [name, projectId] of Object.entries(bound)) {
    await uow.projects.create(newProject({ id: projectId, ownerId: "ann", tenant: "default", name: projectId, slug: projectId, rootPath: `/${projectId}` }));
    await uow.sessionProjects.bind(newSessionProject({ sessionId: sessions[name as Name].id, projectId }));
  }
  if (work.job !== undefined) {
    await uow.jobs.add(newSessionJob({ id: "job", sessionId: sessions[work.job].id, turnId: "t", callId: "c", tool: "x", startedAt: LONG_AGO }));
  }
  const items = await readSessionActivity(createSessionEnv({ uow, clock }), {
    caller: AiCallerSchema.parse({ id: work.caller ?? "ann" }),
    tenant: "default",
    processSessionIds: work.process === undefined ? [] : [sessions[work.process].id],
  });
  await uow.commit();
  const nameOf = new Map(Object.entries(sessions).map(([name, session]) => [session.id, name]));
  return {
    activity: Object.fromEntries(items.map((item) => [nameOf.get(item.sessionId), item.activity])),
    projects: Object.fromEntries(items.map((item) => [nameOf.get(item.sessionId), item.projectId])),
  };
}

describe("session activity", () => {
  test("the open turn changes tone at finalization and returns to blue if generation resumes", async () => {
    const { uow, clock } = fresh();
    const { session, timeline } = await seedSession(uow);
    const turn = await seedTurn(uow, session, timeline, 1);
    await uow.commit();
    const journal = new SessionJournal(uow, session, turn);
    const env = createSessionEnv({ uow, clock });
    const input = { caller: AiCallerSchema.parse({ id: "ann" }), tenant: "default", processSessionIds: [] };
    const stamp = { id: "event", agentId: "agent", turnId: turn.id, at: START };
    let seq = 0;
    for (const [node, expected] of [["exit_guard", Background], ["generate", Turn], [null, Background]] as const) {
      await journal.observeActivity(node === null
        ? AiTurnEndedEvent.schema.parse({ ...stamp, seq: ++seq, state: AiTurnOutcome.Completed, spend: {} })
        : AiGraphEnteredEvent.schema.parse({ ...stamp, seq: ++seq, node, step: 1 }));
      expect((await readSessionActivity(env, input))[0]?.activity).toBe(expected);
      await uow.commit();
    }
  });

  test.each<[string, Work, Expected]>([
    ["nothing running", {}, {}],
    ["own turn, quiet for 30 days", { turn: { root: SessionTurnState.Running } }, { root: Turn }],
    ["pending turn", { turn: { root: SessionTurnState.Pending } }, { root: Turn }],
    ["turn awaiting a tool", { turn: { root: SessionTurnState.AwaitingTool } }, { root: Turn }],
    ["turn awaiting approval", { turn: { root: SessionTurnState.AwaitingApproval } }, {}],
    ["turn awaiting input", { turn: { root: SessionTurnState.AwaitingInput } }, {}],
    ["awaiting approval with a job", { turn: { root: SessionTurnState.AwaitingApproval }, job: "root" }, { root: Background }],
    ["background job", { job: "root" }, { root: Background }],
    ["process", { process: "root" }, { root: Background }],
    ["nested sub-agent", { turn: { grandchild: SessionTurnState.Running } }, { root: Background, child: Background, grandchild: Turn }],
    ["ancestor with its own turn", { turn: { root: SessionTurnState.Running }, process: "child" }, { root: Turn, child: Background }],
    ["no visibility", { turn: { grandchild: SessionTurnState.Running }, job: "root", caller: "bob" }, {}],
  ])("%s", async (_name, work, expected) => {
    expect((await read(work)).activity).toEqual(expected);
  });

  test.each<[string, Partial<Record<Name, string>>, Partial<Record<Name, string | null>>]>([
    ["the nearest bound ancestor's", { root: "p_root" }, { root: "p_root", child: "p_root", grandchild: "p_root" }],
    ["its own binding first", { root: "p_root", child: "p_child" }, { root: "p_root", child: "p_child", grandchild: "p_child" }],
    ["none", {}, { root: null, child: null, grandchild: null }],
  ])("the project is %s", async (_name, bound, expected) => {
    expect((await read({ turn: { grandchild: SessionTurnState.Running } }, bound)).projects).toEqual(expected);
  });
});

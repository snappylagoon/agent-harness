import { describe, expect, test } from "bun:test";

import { aiMessageFromText, AiRole } from "@agent-harness/core";
import {
  type Session,
  SessionTurnState,
  newProject,
  newSessionApprovalAsk,
  newSessionProject,
  sessionMessageOf,
} from "@agent-harness/sessions/records/index";
import { DELEGATE_TASK_CHARS, SUBAGENT_SESSION_TYPE, ensureSubAgentSessionType, listDelegates, taskLine } from "@agent-harness/sessions/services/SessionSubAgents";
import { listAllSessions, listSessions } from "@agent-harness/sessions/services/Sessions";
import { seedSession, seedTurn } from "../db/support";
import { ScriptedGenerator, ann, answer, bob } from "./SubAgentSupport";
import { freshEnv } from "./ServicesCSupport";

type World = Awaited<ReturnType<typeof freshEnv>>;

async function world(): Promise<World> {
  const made = await freshEnv(new ScriptedGenerator(answer("x")));
  await ensureSubAgentSessionType(made.uow);
  await made.uow.commit();
  return made;
}

/** A chat of ann's, bound to `projectId` when given. */
async function chat(w: World, title: string | null, projectId: string | null): Promise<Session> {
  const { session } = await seedSession(w.uow, { ownerId: "ann", title });
  if (projectId !== null) {
    await w.uow.sessionProjects.bind(newSessionProject({ sessionId: session.id, projectId, workspace: null }));
  }
  await w.uow.commit();
  return session;
}

/** A delegate of `parent`: one finished turn that was asked `task`. */
async function delegate(w: World, parent: Session, task: string, projectId: string | null): Promise<Session> {
  const { session, timeline } = await seedSession(w.uow, { ownerId: "ann", sessionType: SUBAGENT_SESSION_TYPE, parentSessionId: parent.id, agentRef: "helper" });
  const turn = await seedTurn(w.uow, session, timeline, 0, { state: SessionTurnState.FinalAnswer, inputTokens: 3, outputTokens: 4 });
  await w.uow.messages.append(sessionMessageOf(turn.id, 0, aiMessageFromText(AiRole.USER, task, { id: `m-${turn.id}` })));
  if (projectId !== null) {
    await w.uow.sessionProjects.bind(newSessionProject({ sessionId: session.id, projectId, workspace: null }));
  }
  await w.uow.commit();
  return session;
}

async function project(w: World): Promise<string> {
  const row = newProject({ tenant: "default", name: "Shop", slug: "shop", rootPath: "/base/shop", ownerId: "ann" });
  await w.uow.projects.create(row);
  await w.uow.commit();
  return row.id;
}

describe("the top_level filter of the session list", () => {
  test.each([
    { name: "listSessions", list: (w: World, topLevel: boolean | null) => listSessions(w.env, { caller: ann, topLevel }) },
    { name: "listAllSessions", list: (w: World, topLevel: boolean | null) => listAllSessions(w.env, { caller: ann, topLevel }) },
  ])("$name: true leaves out a delegate's session, left out keeps it", async ({ list }) => {
    const w = await world();
    const child = await delegate(w, w.session, "dig", null);
    const ids = async (topLevel: boolean | null): Promise<string[]> => (await list(w, topLevel)).items.map((item) => item.id);
    expect(await ids(true)).toEqual([w.session.id]);
    expect(await ids(null)).toContain(child.id);
  });
});

describe("the no_project filter of the session list", () => {
  test.each([
    { name: "listSessions", list: (w: World, input: { noProject?: boolean; projectId?: string }) => listSessions(w.env, { caller: ann, ...input }) },
    { name: "listAllSessions", list: (w: World, input: { noProject?: boolean; projectId?: string }) => listAllSessions(w.env, { caller: ann, ...input }) },
  ])("$name: true keeps the unbound chats, project_id the bound ones, both are refused", async ({ list }) => {
    const w = await world();
    const projectId = await project(w);
    const bound = await chat(w, "Bound", projectId);
    const ids = async (input: { noProject?: boolean; projectId?: string }): Promise<string[]> => (await list(w, input)).items.map((item) => item.id);
    expect(await ids({ noProject: true })).toEqual([w.session.id]);
    expect(await ids({ projectId })).toEqual([bound.id]);
    expect((await ids({})).sort()).toEqual([w.session.id, bound.id].sort());
    await expect(list(w, { noProject: true, projectId })).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("listDelegates", () => {
  test("a chat's scope: its delegates only, each with state, task, parent title and counts", async () => {
    const w = await world();
    const other = await chat(w, "Other", null);
    const child = await delegate(w, w.session, `\n  first line of the task\nsecond`, null);
    await delegate(w, other, "not mine", null);
    await w.uow.approvalAsks.add(
      newSessionApprovalAsk({ askId: "a1", rootSessionId: w.session.id, raisedSessionId: child.id, raisedTurnId: "t", path: [w.session.id, child.id], tool: "bash", createdAt: new Date() }),
    );
    await w.uow.commit();
    await w.uow.sessions.save({ ...w.session, title: "Lead chat" });
    await w.uow.commit();

    const rows = await listDelegates(w.env, { caller: ann, sessionId: w.session.id });
    expect(rows.map((row) => row.id)).toEqual([child.id]);
    expect(rows[0]).toMatchObject({
      task: "first line of the task",
      turnState: SessionTurnState.FinalAnswer,
      turnCount: 1,
      totalTokens: 7,
      pendingApprovals: 1,
      childCount: 0,
      parentTitle: "Lead chat",
    });
  });

  test("a project's scope: the delegates of both of its chats, not of a chat outside it", async () => {
    const w = await world();
    const projectId = await project(w);
    const a = await chat(w, "A", projectId);
    const b = await chat(w, "B", projectId);
    const outside = await chat(w, "Outside", null);
    const first = await delegate(w, a, "one", projectId);
    w.clock.advance(1);
    const second = await delegate(w, b, "two", projectId);
    await delegate(w, outside, "three", null);

    const rows = await listDelegates(w.env, { caller: ann, projectId });
    expect(rows.map((row) => [row.id, row.parentTitle])).toEqual([
      [first.id, "A"],
      [second.id, "B"],
    ]);
  });

  test.each([
    { scope: "chat", input: (w: World) => ({ caller: bob, sessionId: w.session.id }), outcome: "refused" },
    { scope: "project", input: (_w: World, projectId: string) => ({ caller: bob, projectId }), outcome: "empty" },
  ])("a caller who may not view: the $scope scope gives nothing", async ({ input, outcome }) => {
    const w = await world();
    const projectId = await project(w);
    const lead = await chat(w, "A", projectId);
    await delegate(w, lead, "one", projectId);
    const call = listDelegates(w.env, input(w, projectId));
    if (outcome === "refused") {
      await expect(call).rejects.toMatchObject({ code: "session_not_found" });
    } else {
      expect(await call).toEqual([]);
    }
  });

  test.each([
    { name: "none", input: {} },
    { name: "both", input: { sessionId: "s", projectId: "p" } },
  ])("exactly one scope is given ($name is refused)", async ({ input }) => {
    const w = await world();
    await expect(listDelegates(w.env, { caller: ann, ...input })).rejects.toMatchObject({ code: "invalid_input" });
  });

  test("the repository calls do not grow with the children: none per child", async () => {
    const w = await world();
    const calls: Record<string, number> = {};
    // an environment whose repositories count the calls made through them
    const counting = (target: object, name: string): object =>
      new Proxy(target, {
        get(inner, key) {
          const value = Reflect.get(inner, key) as unknown;
          if (typeof value !== "function") {
            return value;
          }
          return (...args: unknown[]) => {
            calls[`${name}.${String(key)}`] = (calls[`${name}.${String(key)}`] ?? 0) + 1;
            return (value as (...a: unknown[]) => unknown).apply(inner, args);
          };
        },
      });
    const uow = new Proxy(w.env.uow, {
      get(inner, key) {
        const value = Reflect.get(inner, key) as unknown;
        return typeof value === "object" && value !== null ? counting(value, String(key)) : value;
      },
    });
    const run = async (): Promise<Record<string, number>> => {
      for (const key of Object.keys(calls)) {
        delete calls[key];
      }
      await listDelegates({ ...w.env, uow }, { caller: ann, sessionId: w.session.id });
      return { ...calls };
    };
    await delegate(w, w.session, "one", null);
    const one = await run();
    for (const task of ["two", "three", "four", "five"]) {
      await delegate(w, w.session, task, null);
    }
    expect(await run()).toEqual(one);
    expect(one["turns.usageOfSessions"]).toBe(1);
    expect([one["turns.usage"], one["turns.onTimeline"], one["approvalAsks.pendingOf"]]).toEqual([undefined, undefined, undefined]);
  });
});

describe("taskLine", () => {
  test.each([
    { text: "\n\n  hello \nworld", line: "hello" },
    { text: "", line: "" },
    { text: "x".repeat(DELEGATE_TASK_CHARS + 50), line: `${"x".repeat(DELEGATE_TASK_CHARS - 1)}…` },
  ])("$line", ({ text, line }) => {
    expect(taskLine(text)).toBe(line);
  });
});

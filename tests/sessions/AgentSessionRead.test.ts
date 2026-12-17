import { describe, expect, test } from "bun:test";

import { z } from "zod";
import { AGENT_SESSION_MAX_LAST, AGENT_SESSION_TOTAL_CHARS, AgentSessionDetail, AiMessageSchema, ProjectRole } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiRole, aiMessageFromText, aiMessageText, aiMessageWithId, defineExtension } from "@agent-harness/core/Messages";
import { agentSessionLineOf, renderAgentSession } from "@agent-harness/sessions/AgentSessionRender";
import { ProjectTeam } from "@agent-harness/sessions/Access";
import { readAgentSession } from "@agent-harness/sessions/AgentSessionRead";
import { AgentSessionState } from "@agent-harness/sessions/AgentSessionState";
import { newProject, newProjectPerson, newSessionJob, newSessionProject, sessionMessageOf, SessionTurnState } from "@agent-harness/sessions/records/index";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { START, fresh, seedSession, seedTurn } from "../db/support";

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const member = AiCallerSchema.parse({ id: "mia" });

/** A session of ann with `turns` turns of `per` messages each; message `t.s` says "m<t>.<s>". */
async function world(turns: number, per: number, state: SessionTurnState = SessionTurnState.FinalAnswer, pad = "") {
  const made = fresh();
  const who = await seedSession(made.uow, { ownerId: ann.id, tenant: "default" });
  for (let depth = 1; depth <= turns; depth += 1) {
    const turn = await seedTurn(made.uow, who.session, who.timeline, depth, { state: depth === turns ? state : SessionTurnState.FinalAnswer, startedAt: START, endedAt: START, lastEventAt: START });
    for (let seq = 0; seq < per; seq += 1) {
      await made.uow.messages.append(sessionMessageOf(turn.id, seq, aiMessageFromText(seq === 0 ? AiRole.USER : AiRole.ASSISTANT, `m${depth}.${seq}${pad}`, { id: `x-${depth}-${seq}` })));
    }
  }
  await made.uow.commit();
  const env = createSessionEnv({ uow: made.uow, clock: made.clock, access: new ProjectTeam(null, () => new Map()) });
  const read = async (input: Partial<Parameters<typeof readAgentSession>[1]> = {}) => await readAgentSession(env, { target: who.session.id, caller: ann, tenant: "default", ...input });
  return { made, who, env, read };
}
const texts = (view: Awaited<ReturnType<typeof readAgentSession>>) => view.messages.map((one) => aiMessageText(one.message));

describe("the tail window", () => {
  test("the last N messages, oldest first, across turns", async () => {
    const w = await world(3, 3);
    const view = await w.read({ last: 4 });
    expect(texts(view)).toEqual(["m2.2", "m3.0", "m3.1", "m3.2"]);
    expect(view.messages.map((one) => one.position)).toEqual(["2.2", "3.0", "3.1", "3.2"]);
    expect(view).toMatchObject({ turns: 3, hasOlder: true });
  });

  test("before pages back, strictly older, until nothing is older", async () => {
    const w = await world(3, 3);
    const first = await w.read({ last: 4 });
    const second = await w.read({ last: 4, before: first.olderCursor });
    expect(texts(second)).toEqual(["m1.1", "m1.2", "m2.0", "m2.1"]);
    expect(second.hasOlder).toBe(true);
    const third = await w.read({ last: 4, before: second.olderCursor });
    expect(texts(third)).toEqual(["m1.0"]);
    expect(third).toMatchObject({ hasOlder: false, olderCursor: null });
  });

  test("the whole history fits: nothing older", async () => {
    const w = await world(1, 2);
    expect(await w.read()).toMatchObject({ hasOlder: false, olderCursor: null, messages: [{ position: "1.0" }, { position: "1.1" }] });
  });

  test("status loads no message", async () => {
    const w = await world(2, 2);
    expect(await w.read({ detail: AgentSessionDetail.Status })).toMatchObject({ messages: [], hasOlder: false, turns: 2 });
  });

  test.each([[0], [AGENT_SESSION_MAX_LAST + 1], [1.5]])("last %p is refused, and the text says 1 to 50", async (last) => {
    const w = await world(1, 1);
    await expect(w.read({ last })).rejects.toMatchObject({ code: "invalid_input", message: `last is a whole number from 1 to ${AGENT_SESSION_MAX_LAST}` });
  });

  test("the whole block stays in the cap, and paging with next_before reaches every message once", async () => {
    const w = await world(1, 45, SessionTurnState.FinalAnswer, "z".repeat(1190));
    const seen: string[] = [];
    let before: string | null = null;
    for (let page = 0; page < 40; page += 1) {
      const out = renderAgentSession(await w.read({ last: 30, before }), { detail: AgentSessionDetail.Messages, scrub: (one) => one });
      expect(out.text.length).toBeLessThanOrEqual(AGENT_SESSION_TOTAL_CHARS);
      seen.unshift(...[...out.text.matchAll(/^#(\d+\.\d+) /gm)].map((one) => one[1] as string));
      before = out.nextBefore;
      if (before === null) {
        break;
      }
    }
    expect(seen).toEqual(Array.from({ length: 45 }, (_, i) => `1.${i}`));
  });

  test.each([["garbage"], [Buffer.from("m:x").toString("base64url")]])("a bad cursor is invalid_input: %s", async (before) => {
    const w = await world(1, 1);
    await expect(w.read({ before })).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("view data", () => {
  test("a running turn shows its committed messages and state working", async () => {
    const w = await world(2, 2, SessionTurnState.Running);
    const view = await w.read();
    expect(view.state).toBe(AgentSessionState.Working);
    expect(texts(view)).toEqual(["m1.0", "m1.1", "m2.0", "m2.1"]);
    expect(view.result).toBeNull();
  });

  test("a finished turn is done and carries the last assistant text, with an age", async () => {
    const w = await world(1, 2);
    w.made.clock.advance(30);
    expect(await w.read()).toMatchObject({ state: AgentSessionState.Done, result: "m1.1", lastActivityAgeSeconds: 30, jobId: null });
  });

  test("an idle session has no turn, no activity and no result", async () => {
    const w = await world(0, 0);
    expect(await w.read()).toMatchObject({ state: AgentSessionState.Idle, turns: 0, messages: [], lastActivityAgeSeconds: null, result: null });
  });

  test("a job id resolves to its child session, with the job result", async () => {
    const w = await world(1, 2);
    const parent = await seedSession(w.made.uow, { ownerId: ann.id, tenant: "default" });
    await w.made.uow.sessions.save({ ...w.who.session, parentSessionId: parent.session.id });
    const turn = await seedTurn(w.made.uow, parent.session, parent.timeline, 1, { state: SessionTurnState.FinalAnswer });
    const job = newSessionJob({ sessionId: parent.session.id, turnId: turn.id, callId: "c", tool: "builder", startedAt: START, childSessionId: w.who.session.id, state: "succeeded", output: "built", finishedAt: START });
    await w.made.uow.jobs.add(job);
    await w.made.uow.commit();
    const view = await w.read({ target: job.id });
    expect(view).toMatchObject({ sessionId: w.who.session.id, jobId: job.id, state: AgentSessionState.Done });
    expect(view.result).toContain("built");
  });
});

describe("a job's child the caller may not view", () => {
  /** ann's job over ann's child session: returns the ids. */
  async function jobWorld() {
    const w = await world(1, 1);
    const parent = await seedSession(w.made.uow, { ownerId: ann.id, tenant: "default" });
    await w.made.uow.sessions.save({ ...w.who.session, parentSessionId: parent.session.id });
    const turn = await seedTurn(w.made.uow, parent.session, parent.timeline, 1, { state: SessionTurnState.FinalAnswer });
    const job = newSessionJob({ sessionId: parent.session.id, turnId: turn.id, callId: "c", tool: "builder", startedAt: START, childSessionId: w.who.session.id, state: "succeeded", output: "built", finishedAt: START });
    await w.made.uow.jobs.add(job);
    await w.made.uow.commit();
    return { w, job, child: w.who.session.id };
  }

  test.each([
    ["another person", bob, "default"],
    ["another tenant", ann, "other"],
  ] as const)("%s: the refusal names the typed job id, not the child session", async (_name, caller, tenant) => {
    const { w, job, child } = await jobWorld();
    const error = (await w.read({ target: job.id, caller, tenant }).catch((one: unknown) => one)) as Error & { code?: string };
    expect(error).toMatchObject({ code: "session_not_found", message: `no session ${job.id}` });
    expect(error.message).not.toContain(child);
    const random = (await w.read({ target: "no-such", caller, tenant }).catch((one: unknown) => one)) as Error;
    expect(random.constructor).toBe(error.constructor);
    expect(random.message).toBe("no session no-such");
  });

  test("the job of a child is the newest one", async () => {
    const { w, job, child } = await jobWorld();
    const later = newSessionJob({ sessionId: job.sessionId, turnId: job.turnId, callId: "c2", tool: "builder", startedAt: new Date(START.getTime() + 10_000), childSessionId: child, state: "succeeded", output: "again", finishedAt: START });
    await w.made.uow.jobs.add(later);
    await w.made.uow.commit();
    expect((await w.read({ target: child })).jobId).toBe(later.id);
  });
});

describe("access", () => {
  test("another owner's session, a missing session and a stray id are refused alike", async () => {
    const w = await world(1, 1);
    const errors: unknown[] = [];
    for (const [target, caller] of [[w.who.session.id, bob], ["no-such-session", ann], ["no-such-session", bob]] as const) {
      errors.push(await w.read({ target, caller }).catch((error: unknown) => error));
    }
    const shape = (error: unknown) => ({ name: (error as Error).constructor.name, code: (error as { code?: string }).code });
    expect(shape(errors[0])).toEqual({ name: "SessionNotFound", code: "session_not_found" });
    expect(errors.map(shape)).toEqual([shape(errors[0]), shape(errors[0]), shape(errors[0])]);
    expect((errors[0] as Error).message.replace(w.who.session.id, "X")).toBe((errors[1] as Error).message.replace("no-such-session", "X"));
  });

  test("a session of another tenant is refused", async () => {
    const w = await world(1, 1);
    await expect(w.read({ tenant: "other" })).rejects.toMatchObject({ code: "session_not_found" });
  });

  test("a project member may read, a stranger may not", async () => {
    const w = await world(1, 1);
    const project = newProject({ tenant: "default", name: "P", slug: "p", rootPath: "/p", ownerId: ann.id });
    await w.made.uow.projects.create(project);
    await w.made.uow.projectPeople.add(newProjectPerson({ projectId: project.id, person: member.id, role: ProjectRole.Viewer }));
    await w.made.uow.sessionProjects.bind(newSessionProject({ sessionId: w.who.session.id, projectId: project.id }));
    await w.made.uow.commit();
    expect(texts(await w.read({ caller: member }))).toEqual(["m1.0"]);
    await expect(w.read({ caller: bob })).rejects.toMatchObject({ code: "session_not_found" });
  });
});

describe("last counts the messages that show a line", () => {
  const stepRole = AiRole.register("step");
  const stepPart = defineExtension("agent_session_test_step", { note: z.string().default("") });
  const step = () => AiMessageSchema.parse({ role: stepRole, content: [stepPart.schema.parse({})] });
  const call = (id: string, text: string) => AiMessageSchema.parse({ role: AiRole.ASSISTANT, content: [{ kind: "text", text }, { kind: "tool_use", toolUseId: id, name: "write_file", input: { path: id } }].filter((part) => part.kind !== "text" || text !== "") });
  const result = (id: string) => AiMessageSchema.parse({ role: AiRole.TOOL, content: [{ kind: "tool_result", toolUseId: id, output: `out-${id}` }] });

  /** Like the live builder: one user message, then per step a step row, a call, its result row; 17 stored rows in one turn. */
  async function builder(calls: number) {
    const made = fresh();
    const who = await seedSession(made.uow, { ownerId: ann.id, tenant: "default" });
    const turn = await seedTurn(made.uow, who.session, who.timeline, 1, { state: SessionTurnState.FinalAnswer, startedAt: START, endedAt: START, lastEventAt: START });
    const rows = [aiMessageFromText(AiRole.USER, "build it")];
    for (let i = 0; i < calls; i += 1) {
      rows.push(step(), call(`t${i}`, i % 2 === 0 ? `writing ${i}` : ""), result(`t${i}`));
    }
    for (const [seq, message] of rows.entries()) {
      await made.uow.messages.append(sessionMessageOf(turn.id, seq, aiMessageWithId(message, `b-${seq}`)));
    }
    await made.uow.commit();
    const env = createSessionEnv({ uow: made.uow, clock: made.clock, access: new ProjectTeam(null, () => new Map()) });
    const read = async (input: Partial<Parameters<typeof readAgentSession>[1]> = {}) => await readAgentSession(env, { target: who.session.id, caller: ann, tenant: "default", ...input });
    const shows = (view: Awaited<ReturnType<typeof readAgentSession>>) => view.messages.filter((one) => agentSessionLineOf(one.message, AgentSessionDetail.Messages) !== null).map((one) => one.position);
    return { read, shows };
  }

  test("the default last shows 10 lines of a 28-row transcript, not a few", async () => {
    const w = await builder(5); // 1 + 5 * 3 = 16 rows, 6 visible
    expect(w.shows(await w.read({ last: 3 }))).toHaveLength(3);
    const many = await builder(9); // 28 rows, 10 visible
    const view = await many.read();
    expect(many.shows(view)).toHaveLength(10);
    expect(view).toMatchObject({ hasOlder: false, olderCursor: null });
    const text = renderAgentSession(view, { detail: AgentSessionDetail.Messages, scrub: (one) => one }).text;
    expect(text).toContain('showing="10" truncated="false"');
  });

  test("paging back walks the visible messages without a skip or a repeat", async () => {
    const w = await builder(12); // 13 visible
    const seen: string[] = [];
    let before: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const view = await w.read({ last: 4, before });
      expect(w.shows(view).length).toBeLessThanOrEqual(4);
      seen.unshift(...w.shows(view));
      if (!view.hasOlder) {
        break;
      }
      before = view.olderCursor;
    }
    expect(seen).toHaveLength(13);
    expect(new Set(seen).size).toBe(13);
    expect(seen).toEqual([...seen].sort((a, b) => Number(a.split(".")[1]) - Number(b.split(".")[1])));
  });

  test("at full a result still pairs with its call, though the result row is not counted", async () => {
    const w = await builder(4);
    const view = await w.read({ last: 1, detail: AgentSessionDetail.Full });
    expect(w.shows(view)).toHaveLength(1);
    const text = renderAgentSession(view, { detail: AgentSessionDetail.Full, scrub: (one) => one }).text;
    expect(text).toContain("write_file out: out-t3");
  });
});

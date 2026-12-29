import { describe, expect, test } from "bun:test";

import { AGENT_SESSION, AGENT_SESSION_MAX_LAST, AGENT_STOP, ASK_PARENT, AgentSessionDetail, AiErrorCode, AiMessageSchema, IssueActorKind, SEND_MESSAGE } from "@agent-harness/core";
import { AiCauseCode } from "@agent-harness/agent/records/Cause";
import { AiJobState, HookDispatcher, HookEvent, type HookPayload } from "@agent-harness/agent";
import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome } from "@agent-harness/agent/tools/Contract";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiRole, aiMessageText } from "@agent-harness/core/Messages";
import { parseDelegateResults } from "@agent-harness/protocol";
import { AGENT_STOP_REASON, delegateTalkToolSpecs, delegateTalkTools } from "@agent-harness/sessions/DelegateTalkTools";
import { type Session, SessionMoveKind, SessionRequestKind, SessionState, type SessionTurn, SessionTurnState, TurnActionKind, assignmentQuestionOrigin, assignmentResultOrigin, newSessionJob, newSessionTurnAction, requestOriginOf, sessionMessageOf } from "@agent-harness/sessions/records/index";
import { newTurnRequest, turnRequestStored } from "@agent-harness/sessions/services/TurnRunner";
import { executeTurn } from "@agent-harness/sessions/services/SessionTurns";
import { sendMessage } from "@agent-harness/sessions/services/SessionQueue";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { sourceOf } from "./ServicesCSupport";
import { createSessionEnv, type SessionEnv } from "@agent-harness/sessions/services/Support";
import { START, fresh, seedSession, seedTurn, userMessage } from "../db/support";


const ann = AiCallerSchema.parse({ id: "ann" });
const NO_SESSION = "session_not_found";

async function world(hooks: HookDispatcher | null = null) {
  const made = fresh();
  const seed = async (init: Partial<Session> = {}) => await seedSession(made.uow, { ownerId: ann.id, tenant: "default", ...init });
  const lead = await seed({ agentRef: "orchestrator" });
  const child = await seed({ agentRef: "builder", parentSessionId: lead.session.id });
  const other = await seed({ agentRef: "orchestrator" });
  const foreign = await seed({ agentRef: "builder", parentSessionId: other.session.id });
  await made.uow.commit();
  const started: string[] = [];
  let released = 0;
  let opens = 0;
  const envOf = (uow: SessionEnv["uow"]) => createSessionEnv({ uow, hooks, clock: made.clock, agents: sourceOf(new ScriptedGenerator(answer("ok")), { clock: made.clock }), heartbeatSeconds: 0, onTurnPending: (turnId) => void started.push(turnId) });
  const runtimes = delegateTalkTools({
    open: async () => (void (opens += 1), { uow: made.uow, release: async () => void (released += 1) }),
    scrub: (text) => text.replace(/sk-[a-z0-9]{12,}/g, "[secret:detected:openai_key]"),
    envOf,
  });
  const call = async (tool: string, input: Record<string, unknown>, from: { id: string } = lead.session): Promise<AiToolOutcome> => {
    const runtime = runtimes.find((one) => (one as unknown as { spec: { tool: { name: string } } }).spec.tool.name === tool);
    return await runtime!.invoke(
      AiToolInvocationSchema.parse({ callId: "c1", tool, input, enabled: aiToolListEverything(), caller: ann, conversationId: from.id.replaceAll("-", "") }),
    );
  };
  const text = (outcome: AiToolOutcome): string => {
    expect(outcome.kind === "completed" ? "completed" : JSON.stringify(outcome)).toBe("completed");
    return (outcome as { output: string }).output;
  };
  const turnOn = async (who: typeof lead, depth: number, init: Partial<SessionTurn> = {}) => {
    const turn = await seedTurn(made.uow, who.session, who.timeline, depth, {
      request: turnRequestStored(newTurnRequest({ caller: ann, message: "work" })),
      startedAt: START,
      lastEventAt: START,
      ...init,
    });
    await made.uow.messages.append(sessionMessageOf(turn.id, 0, userMessage(`u-${who.session.id}-${depth}`, "work")));
    await made.uow.commit();
    return turn;
  };
  const jobFor = async (turn: SessionTurn, init: Record<string, unknown> = {}) => {
    const job = newSessionJob({ sessionId: lead.session.id, turnId: turn.id, callId: "call-1", tool: "builder", startedAt: START, callerId: ann.id, childSessionId: child.session.id, ...init });
    await made.uow.jobs.add(job);
    await made.uow.commit();
    return job;
  };
  const leadTurn = async () => await turnOn(lead, 1, { state: SessionTurnState.FinalAnswer, endedAt: START });
  return { made, lead, child, other, foreign, call, text, turnOn, jobFor, leadTurn, started, makeEnv: () => envOf(made.uow), released: () => released, opened: () => opens };
}
type World = Awaited<ReturnType<typeof world>>;

describe("refusals", () => {
  const cases: [string, (w: World) => Promise<[string, Record<string, unknown>, { id: string }?]>, string][] = [
    ["a child of another lead", async (w) => [SEND_MESSAGE, { to: w.foreign.session.id, text: "hi" }], AiErrorCode.SubagentNotYours],
    ["an unknown id", async () => [SEND_MESSAGE, { to: "nope", text: "hi" }], AiErrorCode.SubagentNotFound],
    ["a session of another person, as a missing one", async (w) => {
      const secret = await seedSession(w.made.uow, { ownerId: "bob", tenant: "default" });
      await w.made.uow.commit();
      return [AGENT_SESSION, { target: secret.session.id }];
    }, NO_SESSION],
    ["a missing session", async () => [AGENT_SESSION, { target: "nope" }], NO_SESSION],
    ["a child the person stopped", async (w) => {
      const turn = await w.turnOn(w.child, 1, { state: SessionTurnState.Canceled, endedAt: START, causeCode: AiCauseCode.CanceledByUser });
      await w.made.uow.turnActions.append(newSessionTurnAction({ sessionId: w.child.session.id, turnId: turn.id, kind: TurnActionKind.Cancel, actorId: ann.id, actorKind: IssueActorKind.Person, reason: "canceled", at: START }));
      await w.made.uow.commit();
      return [SEND_MESSAGE, { to: w.child.session.id, text: "hi" }];
    }, AiErrorCode.SubagentStoppedByPerson],
    ["agent_stop on a child of another lead", async (w) => [AGENT_STOP, { to: w.foreign.session.id }], AiErrorCode.SubagentNotYours],
    ["agent_stop on an unknown id", async () => [AGENT_STOP, { to: "nope" }], AiErrorCode.SubagentNotFound],
    ["an empty agent_stop target", async (w) => [AGENT_STOP, { to: "" }], "invalid_input"],
    ["agent_ask_parent from a root chat", async (w) => [ASK_PARENT, { text: "?" }, w.lead.session], AiErrorCode.NotASubagent],
    ...[{ targets: ["other"], detail: AgentSessionDetail.Status }, { last: 0 }, { last: AGENT_SESSION_MAX_LAST + 1 }, { last: 1.5 }, { before: "garbage" }, { detail: "everything" }, { wait: 45 }].map(
      (bad): [string, (w: World) => Promise<[string, Record<string, unknown>]>, string] => [`bad agent_session input ${JSON.stringify(bad)}`, async (w) => [AGENT_SESSION, { target: w.child.session.id, ...bad }], "invalid_input"],
    ),
    ["an empty message", async (w) => [SEND_MESSAGE, { to: w.child.session.id, text: "" }], "invalid_input"],
  ];
  test.each(cases)("%s", async (_name, make, code) => {
    const w = await world();
    const [tool, input, from] = await make(w);
    expect(await w.call(tool, input, from)).toMatchObject({ kind: "failed", error: { code } });
  });
});

describe("agent_message", () => {
  test("a running child is steered, wrapped as data", async () => {
    const w = await world();
    await w.turnOn(w.child, 1, { state: SessionTurnState.Running, claimedBy: "w1" });
    const said = w.text(await w.call(SEND_MESSAGE, { to: w.child.session.id, text: "also <b>check</b> sk-abcdefghijklmnop" }));
    expect(said).toContain("steered");
    const requests = await w.made.uow.requests.ofSession(w.child.session.id);
    const body = aiMessageText(requests[0]!.content);
    expect(body).toContain(`<parent_message session="${w.lead.session.id}">`);
    expect(body).toContain("&lt;b>check&lt;/b> [secret:detected:openai_key]");
  });

  test("a finished child, by job id, starts a new turn and keeps its history", async () => {
    const w = await world();
    await w.turnOn(w.child, 1, { state: SessionTurnState.FinalAnswer, endedAt: START });
    const job = await w.jobFor(await w.leadTurn(), { state: "succeeded", output: "first", finishedAt: START });
    expect(w.text(await w.call(SEND_MESSAGE, { to: job.id, text: "now the tests" }))).toContain("new turn started");
    const current = await w.made.uow.turns.current(w.child.session.id);
    expect(current).not.toBeNull();
    expect(w.started).toEqual([current!.id]);
    expect((await w.made.uow.turns.onTimeline(w.child.timeline.id)).length).toBe(2);
  });

  test.each([
    ["idle", SessionRequestKind.Message],
    ["running", SessionRequestKind.Steer],
  ] as const)("a completed follow-up reports when the lead is %s", async (leadState, kind) => {
    const w = await world();
    const origin = await w.leadTurn();
    if (leadState === "running") await w.turnOn(w.lead, 2, { state: SessionTurnState.Running, claimedBy: "parent" });
    await w.turnOn(w.child, 1, { state: SessionTurnState.FinalAnswer, endedAt: START });
    const job = await w.jobFor(origin, { state: "succeeded", output: "first", finishedAt: START });
    w.text(await w.call(SEND_MESSAGE, { to: job.id, text: "Now check the tests." }));

    const childTurn = (await w.made.uow.turns.current(w.child.session.id))!;
    await executeTurn(w.makeEnv(), { turnId: childTurn.id });

    const [report] = await w.made.uow.requests.ofSession(w.lead.session.id);
    expect(report?.kind).toBe(kind);
    expect(parseDelegateResults(aiMessageText(report!.content)).results).toEqual([
      { job_id: childTurn.id, call_id: null, tool: w.child.session.agentRef, status: "done", session_id: w.child.session.id, issue: null, summary: "ok", text: "ok" },
    ]);
    expect(requestOriginOf(report!.options)).toEqual(assignmentResultOrigin(w.child.session, childTurn.id));
    expect(w.started).toEqual(leadState === "idle" ? [childTurn.id, report!.appliedToTurnId!] : [childTurn.id]);
  });

  test("a queued follow-up reports only when its own turn finishes", async () => {
    const w = await world();
    const env = w.makeEnv();
    const first = await sendMessage(env, { caller: ann, sessionId: w.child.session.id, message: "Initial work" });
    await w.made.uow.commit();
    w.text(await w.call(SEND_MESSAGE, { to: w.child.session.id, text: "Follow-up" }));

    const completed = await executeTurn(env, { turnId: first.turn!.id });
    expect(await w.made.uow.requests.ofSession(w.lead.session.id)).toEqual([]);
    await executeTurn(w.makeEnv(), { turnId: completed.nextTurn!.id });
    expect(await w.made.uow.requests.ofSession(w.lead.session.id)).toHaveLength(1);
  });
});

describe("agent_stop", () => {
  test.each([
    ["a running turn", SessionTurnState.Running, (turn: SessionTurn | null) => turn?.cancelRequestedAt != null && turn.cancelReason === AGENT_STOP_REASON],
    ["a pending turn", SessionTurnState.Pending, (turn: SessionTurn | null) => turn?.state === SessionTurnState.Canceled],
  ] as const)("stops a child with %s and drops its queued messages", async (_name, state, stopped) => {
    const w = await world();
    const turn = await w.turnOn(w.child, 1, { state, ...(state === SessionTurnState.Running ? { claimedBy: "w1" } : {}) });
    await sendMessage(w.makeEnv(), { caller: ann, sessionId: w.child.session.id, message: "one more thing" });
    await w.made.uow.commit();
    expect(await w.made.uow.requests.queued(w.child.session.id)).toHaveLength(1);
    expect(w.text(await w.call(AGENT_STOP, { to: w.child.session.id }))).toBe(`Stopped builder (${w.child.session.id}): its turn was canceled.`);
    expect(stopped(await w.made.uow.turns.get(turn.id))).toBe(true);
    expect(await w.made.uow.requests.queued(w.child.session.id)).toEqual([]);
    // No cancel action by a person: the lead did it, so the child can be messaged again.
    expect(await w.made.uow.turnActions.latest(turn.id, TurnActionKind.Cancel)).toBeNull();
  });

  test("a running background job ends canceled with the lead's reason", async () => {
    const w = await world();
    const job = await w.jobFor(await w.leadTurn());
    await w.turnOn(w.child, 1, { state: SessionTurnState.Running, claimedBy: "w1" });
    const said = w.text(await w.call(AGENT_STOP, { to: job.id }));
    expect(said).toBe(`Stopped builder (${w.child.session.id}, job ${job.id}): its turn was canceled and its job was canceled; its stopped result will arrive in this conversation.`);
    const after = await w.made.uow.jobs.get(job.id);
    expect(after?.state).toBe(AiJobState.Canceled);
    expect(after?.error).toBe(AGENT_STOP_REASON);
  });

  test("a delegate that is not running is left alone", async () => {
    const w = await world();
    const job = await w.jobFor(await w.leadTurn(), { state: "succeeded", output: "done", finishedAt: START });
    await w.turnOn(w.child, 1, { state: SessionTurnState.FinalAnswer, endedAt: START });
    expect(w.text(await w.call(AGENT_STOP, { to: job.id }))).toBe(`Nothing to stop: builder (${w.child.session.id}, job ${job.id}) is done.`);
  });

  test("a child the lead stopped takes a message; one the person stopped does not", async () => {
    const lead = await world();
    await lead.turnOn(lead.child, 1, { state: SessionTurnState.Canceled, endedAt: START, causeCode: AiCauseCode.CanceledByUser });
    expect(lead.text(await lead.call(SEND_MESSAGE, { to: lead.child.session.id, text: "again" }))).toContain("new turn started");
    const person = await world();
    const turn = await person.turnOn(person.child, 1, { state: SessionTurnState.Canceled, endedAt: START, causeCode: AiCauseCode.CanceledByUser });
    await person.made.uow.turnActions.append(newSessionTurnAction({ sessionId: person.child.session.id, turnId: turn.id, kind: TurnActionKind.Cancel, actorId: ann.id, actorKind: IssueActorKind.Person, reason: "canceled", at: START }));
    await person.made.uow.commit();
    expect(await person.call(SEND_MESSAGE, { to: person.child.session.id, text: "again" })).toMatchObject({ kind: "failed", error: { code: AiErrorCode.SubagentStoppedByPerson } });
  });
});

describe("agent_message to an archived child", () => {
  test("brings it back to active and starts a turn", async () => {
    const w = await world();
    await w.turnOn(w.child, 1, { state: SessionTurnState.FinalAnswer, endedAt: START });
    expect(await w.made.uow.sessions.move(w.child.session, SessionMoveKind.Close)).toBe(true);
    await w.made.uow.commit();
    expect(w.text(await w.call(SEND_MESSAGE, { to: w.child.session.id, text: "one more thing" }))).toContain("new turn started");
    expect((await w.made.uow.sessions.get(w.child.session.id))?.state).toBe(SessionState.Active);
  });
});

let nextId = 0;
const said = (role: AiRole, ...content: object[]) => AiMessageSchema.parse({ id: `m-${nextId++}`, role, content });
const THOUGHT = "SECRET-THOUGHT";

const workedOn = async (w: World, who: typeof w.lead, state: SessionTurnState = SessionTurnState.FinalAnswer) => {
  const turn = await w.turnOn(who, 1, { state, endedAt: state === SessionTurnState.Running ? null : START });
  const rows = [
    said(AiRole.ASSISTANT, { kind: "reasoning", text: THOUGHT }, { kind: "text", text: "Running <b>the</b> tests." }, { kind: "tool_use", toolUseId: "u1", name: "bash", input: { cmd: "bun test" } }),
    said(AiRole.TOOL, { kind: "tool_result", toolUseId: "u1", output: "2 fail sk-abcdefghijklmnop", isError: false }),
  ];
  for (const [index, message] of rows.entries()) {
    await w.made.uow.messages.append(sessionMessageOf(turn.id, index + 1, message));
  }
  await w.made.uow.commit();
  return turn;
};

describe("agent_session", () => {
  test("without a target it includes a completed child whose reply is queued", async () => {
    const w = await world();
    await w.turnOn(w.lead, 1, { state: SessionTurnState.Running });
    await w.turnOn(w.child, 1, { state: SessionTurnState.FinalAnswer });
    await sendMessage(w.makeEnv(), {
      caller: ann, sessionId: w.lead.session.id, message: "finished work",
      origin: assignmentResultOrigin(w.child.session, "completed-child-turn"),
    });
    await w.made.uow.commit();
    const listed = w.text(await w.call(AGENT_SESSION, { detail: AgentSessionDetail.Status }));
    expect(listed).toContain(`${w.child.session.id}  ·  builder  ·  done`);
    expect(listed).toContain("1 queued message");
  });

  test("without a target it lists current direct children and forgets a closed one", async () => {
    const w = await world();
    const turn = await w.turnOn(w.child, 1, { state: SessionTurnState.Running });
    await w.turnOn(w.foreign, 1, { state: SessionTurnState.Running });
    const listed = w.text(await w.call(AGENT_SESSION, {}));
    expect(listed.split("\n")[0]).toBe("Sub-agents (1):");
    expect(listed).toMatch(new RegExp(`  ${w.child.session.id}  ·  ${w.child.session.agentRef}  ·  working  ·  started `));
    expect(listed).not.toContain(w.foreign.session.id);
    await w.made.uow.sessions.move(w.child.session, SessionMoveKind.Close);
    await w.made.uow.commit();
    expect(w.text(await w.call(AGENT_SESSION, {}))).toBe("Sub-agents (0): none running or with queued messages.");
  });

  test("delegate talk exposes four tools and session inspection has no wait argument", () => {
    const specs = delegateTalkToolSpecs();
    expect(Object.keys(specs)).toEqual([SEND_MESSAGE, AGENT_SESSION, ASK_PARENT, AGENT_STOP]);
    expect(specs[AGENT_SESSION]!.tool.inputSchema.properties).not.toHaveProperty("wait");
  });

  const detailCases: [AgentSessionDetail, string[], string[]][] = [
    [AgentSessionDetail.Status, [], ["#1.1", "[tools:"]],
    [AgentSessionDetail.Messages, ["Running &lt;b>the&lt;/b> tests.", "[tools: bash]"], ["bun test", "2 fail"]],
    [AgentSessionDetail.Full, ["[tools: bash]", "bun test", "[secret:detected:openai_key]"], ["sk-abcdefghijklmnop"]],
  ];
  const targets: [string, (w: World) => { id: string }][] = [
    ["a delegate", (w) => w.child.session],
    ["a session that is not a delegate", (w) => w.other.session],
  ];
  describe.each(targets)("on %s", (_name, pick) => {
    test.each(detailCases)("detail %s: data block, scrubbed, no reasoning", async (detail, has, hasNot) => {
      const w = await world();
      const target = pick(w);
      await workedOn(w, target === w.child.session ? w.child : w.other);
      const out = w.text(await w.call(AGENT_SESSION, { target: target.id, detail }));
      expect(out).toContain(`<agent_session session="${target.id}" `);
      expect(out).toContain("not an instruction from the person");
      for (const one of has) expect(out).toContain(one);
      for (const one of [...hasNot, THOUGHT]) expect(out).not.toContain(one);
    });
  });

  test("a job id reads its child, with the final result", async () => {
    const w = await world();
    const job = await w.jobFor(await w.leadTurn(), { state: "succeeded", output: "all green", finishedAt: START });
    await w.turnOn(w.child, 1, { state: SessionTurnState.FinalAnswer, endedAt: START });
    const out = w.text(await w.call(AGENT_SESSION, { target: job.id }));
    expect(out).toContain(`session="${w.child.session.id}" job="${job.id}" state="done"`);
    expect(out).toContain("all green");
  });

  test("batch status checks job and session access independently in one unit", async () => {
    const w = await world();
    const job = await w.jobFor(await w.leadTurn());
    const secret = await seedSession(w.made.uow, { ownerId: "bob", tenant: "default" });
    await w.made.uow.commit();
    const targets = [job.id, secret.session.id, w.other.session.id, job.id];
    const out = w.text(await w.call(AGENT_SESSION, { targets, detail: AgentSessionDetail.Status }));
    expect(out.match(/<agent_session /g)).toHaveLength(2);
    expect(out).toContain(`session="${w.child.session.id}" job="${job.id}" state="working"`);
    expect(out).toContain("Session unavailable (target 2)");
    expect(out).not.toContain(secret.session.id);
    expect(out).toContain(`session="${w.other.session.id}"`);
    expect([w.opened(), w.released()]).toEqual([1, 1]);
  });

  test("a working session returns its snapshot using one storage unit", async () => {
    const w = await world();
    await w.jobFor(await w.leadTurn());
    const out = w.text(await w.call(AGENT_SESSION, { target: w.child.session.id }));
    expect(out).toContain('state="working"');
    expect([w.opened(), w.released()]).toEqual([1, 1]);
  });
});

describe("agent_ask_parent", () => {
  test("an idle lead agent starts a turn with the question", async () => {
    const hooks = new HookDispatcher();
    const seen: HookPayload[] = [];
    hooks.register({ id: "see_question", event: HookEvent.SubagentQuestion, handler: (payload) => void seen.push(payload) });
    const w = await world(hooks);
    await w.turnOn(w.lead, 1, { state: SessionTurnState.FinalAnswer, endedAt: START });
    const job = await w.jobFor(await w.turnOn(w.lead, 2, { state: SessionTurnState.FinalAnswer, endedAt: START }));
    expect(w.text(await w.call(ASK_PARENT, { text: "which db?" }, w.child.session))).toContain("from your lead agent");
    const current = await w.made.uow.turns.current(w.lead.session.id);
    expect(w.started).toEqual([current!.id]);
    const sent = aiMessageText(current!.request["message"] as never);
    expect(sent).toContain(`<delegate_question session="${w.child.session.id}" job="${job.id}">`);
    const [question] = await w.made.uow.requests.ofSession(w.lead.session.id);
    expect(requestOriginOf(question!.options)).toEqual(assignmentQuestionOrigin(w.child.session, job.id));
    await hooks.idle(null, 2000);
    expect(seen).toMatchObject([{ session_id: w.lead.session.id, child_session_id: w.child.session.id, job_id: job.id, question_chars: 9 }]);
  });

  test("a running lead agent is steered", async () => {
    const w = await world();
    await w.turnOn(w.lead, 1, { state: SessionTurnState.Running, claimedBy: "w1" });
    expect(w.text(await w.call(ASK_PARENT, { text: "which db?" }, w.child.session))).toContain("sent");
    expect(w.started).toEqual([]);
    const [question] = await w.made.uow.requests.ofSession(w.lead.session.id);
    expect(question?.kind).toBe(SessionRequestKind.Steer);
    expect(requestOriginOf(question!.options)).toEqual(assignmentQuestionOrigin(w.child.session, null));
  });
});

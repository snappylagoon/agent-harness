import { describe, expect, test } from "bun:test";

import { defaultClient } from "@agent-harness/core/bindings/Defaults";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { AiReasoningEffort } from "@agent-harness/core/reasoning/Effort";
import { aiMessageText } from "@agent-harness/core/Messages";
import { SessionTurnState } from "@agent-harness/sessions/records/index";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { listDelegates, listSubAgentSessions, listSubAgents } from "@agent-harness/sessions/services/SessionSubAgents";
import { cancelJob, listJobs } from "@agent-harness/sessions/services/SessionJobs";
import { getSession } from "@agent-harness/sessions/services/Sessions";
import { sourceOf } from "./ServicesCSupport";
import {
  ScriptedGenerator,
  SlowModel,
  ann,
  answer,
  bob,
  callThenAnswer,
  childrenOfLead,
  delegateAgent,
  lookup,
  noteTool,
  subAgentWorld,
  toolCall,
  until,
} from "./SubAgentSupport";

class ReasoningGenerator extends ScriptedGenerator {
  override async capabilities(address?: string) {
    const caps = await super.capabilities(address);
    return {
      ...caps,
      input: {
        ...caps.input,
        reasoning: {
          ...caps.input.reasoning,
          supportedEfforts: new Set(address === "test:no-reasoning" ? [] : [AiReasoningEffort.Off, AiReasoningEffort.Medium, AiReasoningEffort.High]),
        },
      },
    };
  }

  override textSettings(address: string, values: Readonly<Record<string, unknown>> = {}) {
    return super.textSettings(address, { reasoning: AiReasoningEffort.High, ...values });
  }
}

const stateOf = async (world: Awaited<ReturnType<typeof subAgentWorld>>, sessionId: string): Promise<string> => {
  const session = await world.uow.sessions.get(sessionId);
  const turns = await world.uow.turns.onTimeline(session!.activeTimelineId as string);
  await world.uow.commit();
  return turns[0]!.state;
};

const LIVE_STATES: readonly string[] = [
  SessionTurnState.Pending,
  SessionTurnState.Running,
  SessionTurnState.AwaitingApproval,
  SessionTurnState.AwaitingInput,
  SessionTurnState.AwaitingTool,
];

const researcher = (script: ScriptedGenerator = new ScriptedGenerator(toolCall("lookup", { input: { key: "k" } }), answer("platform-team"))) => ({
  name: "researcher",
  description: "Finds who owns what.",
  agent: delegateAgent("researcher", script, { tools: [lookup] }),
});

describe("a delegate run through a session is a child session", () => {
  test("it has the parent links, one turn, and its messages, calls and events stored", async () => {
    const world = await subAgentWorld(callThenAnswer("researcher", "who owns atlas?", "It is platform-team."), () => [researcher()]);
    const out = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "Who owns atlas?" });
    await world.uow.commit();

    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
    const kids = await childrenOfLead(world);
    expect(kids).toHaveLength(1);
    const child = kids[0]!;
    expect(child).toMatchObject({
      sessionType: "subagent",
      agentRef: "researcher",
      ownerId: "ann",
      parentSessionId: world.session.id,
      parentTurnId: out.turn.id,
      title: "researcher: who owns atlas?",
    });
    expect(child.parentCallId).not.toBeNull();

    const turns = await world.uow.turns.onTimeline(child.activeTimelineId as string);
    expect(turns).toHaveLength(1);
    const turn = turns[0]!;
    expect(turn.state).toBe(SessionTurnState.FinalAnswer);
    const stored = await world.uow.messages.ofTurns([turn.id]);
    const texts = stored.map((row) => aiMessageText(row.message));
    expect(texts).toContain("who owns atlas?");
    expect(texts).toContain("platform-team");
    const calls = await world.uow.toolCalls.ofTurn(turn.id);
    expect(calls.map((call) => call.call.name)).toEqual(["lookup"]);
    expect(await world.uow.events.last(turn.id)).toBeGreaterThan(0);
    expect(turn.inputTokens).toBeGreaterThan(0);
  });

  test.each([
    ["inherits the lead's model and reasoning when none is given", undefined, undefined, "deepseek:deepseek-flash", "medium"],
    ["keeps reasoning when the same model is named explicitly", "deepseek:deepseek-flash", undefined, "deepseek:deepseek-flash", "medium"],
    ["runs on a switched model without stale reasoning", "deepseek:deepseek-v4-pro", undefined, "deepseek:deepseek-v4-pro", undefined],
    ["overrides reasoning on the inherited model", undefined, "high", "deepseek:deepseek-flash", "high"],
    ["overrides reasoning on a switched model", "deepseek:deepseek-v4-pro", "medium", "deepseek:deepseek-v4-pro", "medium"],
    ["preserves explicit off rather than inheriting medium", undefined, "off", "deepseek:deepseek-flash", "off"],
  ] as const)("a delegate %s", async (_name, chosen, reasoning, expectedModel, expectedReasoning) => {
    const call = toolCall("researcher", { input: { task: "who owns atlas?", ...(chosen === undefined ? {} : { model: chosen }), ...(reasoning === undefined ? {} : { reasoning }) } });
    const script = new ReasoningGenerator(answer("platform-team"));
    const world = await subAgentWorld([], () => [{ ...researcher(script), validateModel: async () => null }], { lead: new ReasoningGenerator(call, answer("It is platform-team.")) });
    const model = "deepseek:deepseek-flash";
    const out = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "Who owns atlas?", settings: { generation: { text: { kind: "text", model, reasoning: "medium" } } } });
    await world.uow.commit();
    const child = (await childrenOfLead(world))[0]!;
    const turns = await world.uow.turns.onTimeline(child.activeTimelineId as string);
    expect(out.turn.model).toBe(model);
    expect(turns[0]!.model).toBe(expectedModel);
    expect((turns[0]!.snapshot["settings"] as { generation?: { text?: { reasoning?: string } } } | undefined)?.generation?.text?.reasoning).toBe(expectedReasoning);
    expect(child.labels.model).toBe(expectedModel);
    expect(child.labels.reasoning).toBe(expectedReasoning);
    expect(script.requests[0]!.reasoning?.effort).toBe(expectedReasoning === "off" ? "none" : expectedReasoning ?? "high");
  });

  test("explicit child reasoning survives a later turn with a fresh agent source", async () => {
    const call = toolCall("researcher", { input: { task: "find owner", reasoning: "high" } });
    const world = await subAgentWorld([], () => [{ ...researcher(new ReasoningGenerator(answer("found"))), validateModel: async () => null }], {
      lead: new ReasoningGenerator(call, answer("done")),
    });
    await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go", settings: { generation: { text: { kind: "text", model: "deepseek:deepseek-flash", reasoning: "medium" } } } });
    await world.uow.commit();
    const [child] = await childrenOfLead(world);
    const continuation = new ReasoningGenerator(answer("continued"));
    const next = await generate({ ...world.env, agents: sourceOf(continuation) }, { caller: ann, sessionId: child!.id, message: "continue" });
    await world.uow.commit();
    expect(next.turn.snapshot["settings"]).toMatchObject({ generation: { text: { model: "deepseek:deepseek-flash", reasoning: "high" } } });
    expect(continuation.requests[0]!.reasoning?.effort).toBe("high");
  });

  test.each([
    ["unknown effort", { reasoning: "warp" }],
    ["incompatible model", { model: "test:no-reasoning", reasoning: "high" }],
  ])("rejects %s before creating a child session", async (_name, selection) => {
    const script = new ReasoningGenerator(answer("must not run"));
    const call = toolCall("researcher", { input: { task: "find owner", ...selection } });
    const world = await subAgentWorld([], () => [{ ...researcher(script), validateModel: async () => null }], { lead: new ReasoningGenerator(call, answer("could not delegate")) });
    const client = defaultClient();
    const env = { ...world.env, client: new Proxy(client, { get(target, property, receiver) {
      if (property !== "resolve") return Reflect.get(target, property, receiver);
      return async (address: string) => {
        const resolved = await target.resolve(address === "test:no-reasoning" ? "deepseek:deepseek-flash" : address);
        if (isAiCallError(resolved) || address !== "test:no-reasoning") return resolved;
        return { ...resolved, capabilities: await script.capabilities(address) };
      };
    } }) };
    const out = await generate(env, { caller: ann, sessionId: world.session.id, message: "go", settings: { generation: { text: { kind: "text", model: "deepseek:deepseek-flash", reasoning: "medium" } } } });
    await world.uow.commit();
    expect(await childrenOfLead(world)).toHaveLength(0);
    expect(script.calls).toBe(0);
    const calls = await world.uow.toolCalls.ofTurn(out.turn.id);
    expect(calls.find((row) => row.call.name === "researcher")!.call.state).toBe("failed");
  });

  test("the lead's transcript has the session marker on the tool result", async () => {
    const world = await subAgentWorld(callThenAnswer("researcher", "who owns atlas?"), () => [researcher()]);
    const out = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    const child = (await childrenOfLead(world))[0]!;
    const leadCalls = await world.uow.toolCalls.ofTurn(out.turn.id);
    const delegated = leadCalls.find((call) => call.call.name === "researcher");
    const text = delegated?.call.result === null || delegated === undefined ? "" : JSON.stringify(delegated.call.result);
    expect(text).toContain(`platform-team (sub-agent session ${child.id})`);
    expect(delegated?.call.callId).toBe(child.parentCallId as string);
  });

  test("the child's provenance names its session when the runtime is invoked through the runner", async () => {
    const finished: (string | null | undefined)[] = [];
    const world = await subAgentWorld(callThenAnswer("researcher", "t"), () => [
      { ...researcher(), onFinish: (finish) => void finished.push(finish.childSessionId) },
    ]);
    await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    const child = (await childrenOfLead(world))[0]!;
    expect(finished).toEqual([child.id]);
  });
});

describe("listSubAgentSessions", () => {
  test("by session and by turn, with the parent's access rules", async () => {
    const world = await subAgentWorld(
      [toolCall("researcher", { input: { task: "first" } }), answer("one"), toolCall("researcher", { input: { task: "second" } }), answer("two")],
      () => [researcher(new ScriptedGenerator(answer("r1"), answer("r2")))],
    );
    const first = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "a" });
    await world.uow.commit();
    const second = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "b" });
    await world.uow.commit();

    const all = await listSubAgentSessions(world.env, { caller: ann, sessionId: world.session.id });
    expect(all.map((child) => child.title).sort()).toEqual(["researcher: first", "researcher: second"]);
    const ofFirst = await listSubAgentSessions(world.env, { caller: ann, sessionId: world.session.id, turnId: first.turn.id });
    expect(ofFirst.map((child) => child.title)).toEqual(["researcher: first"]);
    const ofSecond = await listSubAgentSessions(world.env, { caller: ann, sessionId: world.session.id, turnId: second.turn.id });
    expect(ofSecond.map((child) => child.title)).toEqual(["researcher: second"]);

    const child = all[0]!;
    expect((await getSession(world.env, { caller: ann, sessionId: child.id })).session.id).toBe(child.id);
    await expect(getSession(world.env, { caller: bob, sessionId: child.id })).rejects.toMatchObject({ code: "session_not_found" });
    await expect(listSubAgentSessions(world.env, { caller: bob, sessionId: world.session.id })).rejects.toMatchObject({
      code: "session_not_found",
    });
    await expect(
      listSubAgentSessions(world.env, { caller: ann, sessionId: world.session.id, turnId: child.parentTurnId === null ? "x" : "00000000-0000-0000-0000-000000000000" }),
    ).rejects.toMatchObject({ code: "turn_not_found" });
  });

  test("a policy that lets someone view the parent lets them read its child", async () => {
    const world = await subAgentWorld(callThenAnswer("researcher", "t"), () => [researcher(new ScriptedGenerator(answer("r")))]);
    await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    const child = (await childrenOfLead(world))[0]!;
    const parentId = world.session.id;
    const env = { ...world.env, access: { ...world.env.access, canView: (_caller: unknown, session: { id: string }) => session.id === parentId } };
    const seen = await getSession(env as typeof world.env, { caller: bob, sessionId: child.id });
    expect(seen.session.id).toBe(child.id);
  });
});

describe("the lead's person answers the child's asks", () => {
  const writer = (saved: string[]) => [
    {
      name: "worker",
      description: "Saves notes.",
      agent: delegateAgent("worker", new ScriptedGenerator(toolCall("save_note", { input: { text: "ship it" } }), answer("saved")), {
        tools: [noteTool(saved)],
      }),
    },
  ];

  test("approved: the lead's approver is asked once and the write happens in the child", async () => {
    const world = await subAgentWorld(callThenAnswer("worker", "save it"), writer);
    const out = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(world.saved).toEqual(["ship it"]);
    expect(world.asked.count).toBe(1);
  });

  test("refused: the child's turn ends canceled, nothing is written, and the lead's call fails", async () => {
    const world = await subAgentWorld(callThenAnswer("worker", "save it"), writer, { approve: false });
    const out = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    expect(world.saved).toEqual([]);
    const child = (await childrenOfLead(world))[0]!;
    const turns = await world.uow.turns.onTimeline(child.activeTimelineId as string);
    expect(turns[0]!.state).toBe(SessionTurnState.Canceled);
    const leadCalls = await world.uow.toolCalls.ofTurn(out.turn.id);
    expect(leadCalls.find((call) => call.call.name === "worker")?.call.state).toBe("failed");
  });
});

describe("stopping the lead", () => {
  test("cancels a foreground child's turn, which writes nothing", async () => {
    const saved: string[] = [];
    const workerModel = new SlowModel(400, toolCall("save_note", { input: { text: "after the stop" } }), answer("done"));
    const world = await subAgentWorld(callThenAnswer("worker", "save"), () => [
      { name: "worker", description: "d", agent: delegateAgent("worker", workerModel, { tools: [noteTool(saved)] }) },
    ]);
    const run = generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    void workerModel.started.then(() => run.cancel("stop"));
    const out = await run;
    await world.uow.commit();
    expect(out.turn.state).toBe(SessionTurnState.Canceled);
    await workerModel.waited;
    const child = (await childrenOfLead(world))[0]!;
    await until(async () => !LIVE_STATES.includes(await stateOf(world, child.id)), 30_000);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const turns = await world.uow.turns.onTimeline(child.activeTimelineId as string);
    await world.uow.commit();
    expect(turns[0]!.state).toBe(SessionTurnState.Canceled);
    expect(saved).toEqual([]);
    expect(world.saved).toEqual([]);
  });
});

describe("a grandchild", () => {
  test("is linked to the child", async () => {
    const grandchild = delegateAgent("digger", new ScriptedGenerator(answer("dug")));
    const middle = delegateAgent("middle", new ScriptedGenerator(toolCall("digger", { input: { task: "dig" } }), answer("middle done")), {
      delegates: [{ name: "digger", description: "Digs.", agent: grandchild }],
    });
    const world = await subAgentWorld(callThenAnswer("middle", "go deeper"), () => [{ name: "middle", description: "Delegates.", agent: middle }]);
    const out = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);

    const child = (await childrenOfLead(world))[0]!;
    const turns = await world.uow.turns.onTimeline(child.activeTimelineId as string);
    const grand = await world.uow.sessions.childrenOf(child.id);
    await world.uow.commit();
    expect(grand).toHaveLength(1);
    expect(grand[0]).toMatchObject({ agentRef: "digger", parentSessionId: child.id, parentTurnId: turns[0]!.id, ownerId: "ann" });
    expect(grand[0]!.parentSessionId).not.toBe(world.session.id);
  });
});

describe("listSubAgents: each child with how its work stands", () => {
  test("a finished child shows its turn state, times, turns and tokens; a child with a grandchild counts it", async () => {
    const grandchild = delegateAgent("digger", new ScriptedGenerator(answer("dug")));
    const middle = delegateAgent("middle", new ScriptedGenerator(toolCall("digger", { input: { task: "dig" } }), answer("middle done")), {
      delegates: [{ name: "digger", description: "Digs.", agent: grandchild }],
    });
    const world = await subAgentWorld(callThenAnswer("middle", "go deeper"), () => [{ name: "middle", description: "Delegates.", agent: middle }]);
    await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();

    const [child] = await listSubAgents(world.env, { caller: ann, sessionId: world.session.id });
    expect(child).toMatchObject({ agentRef: "middle", turnState: SessionTurnState.FinalAnswer, turnCount: 1, childCount: 1, pendingApprovals: 0 });
    expect(child!.startedAt).toBeInstanceOf(Date);
    expect(child!.endedAt).toBeInstanceOf(Date);
    const [grand] = await listSubAgents(world.env, { caller: ann, sessionId: child!.id });
    expect(grand).toMatchObject({ agentRef: "digger", turnState: SessionTurnState.FinalAnswer, turnCount: 1, childCount: 0 });
  });

  test("it keeps the access rules of listSubAgentSessions", async () => {
    const world = await subAgentWorld(callThenAnswer("researcher", "t"), () => [researcher(new ScriptedGenerator(answer("r")))]);
    await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    await expect(listSubAgents(world.env, { caller: bob, sessionId: world.session.id })).rejects.toMatchObject({ code: "session_not_found" });
  });
});

describe("a background delegate", () => {
  test("returns a handle at once with the child's session, and the child's turn outlives the lead's", async () => {
    const world = await subAgentWorld(callThenAnswer("slowpoke", "think hard", "started it"), () => [
      {
        name: "slowpoke",
        description: "Thinks slowly.",
        background: true,
        agent: delegateAgent("slowpoke", new SlowModel(500, answer("deep thought"))),
      },
    ]);
    const out = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);

    const child = (await childrenOfLead(world))[0]!;
    const leadCalls = await world.uow.toolCalls.ofTurn(out.turn.id);
    const result = JSON.stringify(leadCalls.find((call) => call.call.name === "slowpoke")?.call.result);
    expect(result).toContain("Started job");
    expect(result).toContain(child.id);

    const turns = await world.uow.turns.onTimeline(child.activeTimelineId as string);
    await world.uow.commit();
    expect(turns[0]!.state === SessionTurnState.Running || turns[0]!.state === SessionTurnState.Pending).toBe(true);
    await until(async () => {
      const now = await world.uow.turns.get(turns[0]!.id);
      await world.uow.commit();
      return now !== null && now.state === SessionTurnState.FinalAnswer;
    });
  });
});

describe("a background delegate and its job", () => {
  const slow = (saved: string[]) => [
    {
      name: "slowpoke",
      description: "Thinks slowly.",
      background: true,
      agent: delegateAgent("slowpoke", new SlowModel(600, toolCall("save_note", { input: { text: "late" } }), answer("deep thought")), {
        tools: [noteTool(saved)],
      }),
    },
  ];

  test("stopping the lead does not stop it", async () => {
    const lead = new SlowModel(300, toolCall("slowpoke", { input: { task: "think" } }), answer("started"));
    const world = await subAgentWorld([], slow, { lead });
    const run = generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    void until(async () => (await childrenOfLead(world)).length === 1, 30_000).then(() => run.cancel("stop"));
    const out = await run;
    await world.uow.commit();
    expect(out.turn.state).toBe(SessionTurnState.Canceled);
    const child = (await childrenOfLead(world))[0]!;
    expect(await stateOf(world, child.id)).not.toBe(SessionTurnState.Canceled);
    await until(async () => (await stateOf(world, child.id)) === SessionTurnState.FinalAnswer || (await stateOf(world, child.id)) === SessionTurnState.Canceled, 30_000);
    expect(await stateOf(world, child.id)).toBe(SessionTurnState.FinalAnswer);
  });

  test("cancelling the job cancels the child's turn", async () => {
    const world = await subAgentWorld(callThenAnswer("slowpoke", "think", "started"), slow);
    await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    const child = (await childrenOfLead(world))[0]!;
    const jobs = await listJobs(world.env, { caller: ann, sessionId: world.session.id });
    await world.uow.commit();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.childSessionId).toBe(child.id);
    await cancelJob(world.env, { caller: ann, jobId: jobs[0]!.id });
    await world.uow.commit();
    await until(async () => (await stateOf(world, child.id)) === SessionTurnState.Canceled, 30_000);
    expect(world.saved).toEqual([]);
  });
});

describe("listDelegates: what the Agents tab shows of a lead spawned with the scripted model", () => {
  test("a chat with no project lists its delegate and, under it, the delegate's own (the whole tree)", async () => {
    const grandchild = delegateAgent("digger", new ScriptedGenerator(answer("dug")));
    const middle = delegateAgent("middle", new ScriptedGenerator(toolCall("digger", { input: { task: "dig" } }), answer("middle done")), {
      delegates: [{ name: "digger", description: "Digs.", agent: grandchild }],
    });
    const world = await subAgentWorld(callThenAnswer("middle", "go deeper"), () => [{ name: "middle", description: "Delegates.", agent: middle }]);
    await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();

    const rows = await listDelegates(world.env, { caller: ann, sessionId: world.session.id });
    const byName = new Map(rows.map((row) => [row.agentRef, row] as const));
    expect(rows.map((row) => [row.agentRef, row.agentState]).sort()).toEqual([
      ["digger", "done"],
      ["middle", "done"],
    ]);
    expect(byName.get("digger")!.parentSessionId).toBe(byName.get("middle")!.id);
  });

  test("a background delegate is listed as working while the lead has already finished", async () => {
    const world = await subAgentWorld(callThenAnswer("slowpoke", "think hard", "started it"), () => [
      { name: "slowpoke", description: "Thinks slowly.", background: true, agent: delegateAgent("slowpoke", new SlowModel(300, answer("deep thought"))) },
    ]);
    await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();

    const [row] = await listDelegates(world.env, { caller: ann, sessionId: world.session.id });
    expect(row).toMatchObject({ agentRef: "slowpoke", agentState: "working" });
    await until(async () => {
      const [now] = await listDelegates(world.env, { caller: ann, sessionId: world.session.id });
      await world.uow.commit();
      return now!.turnState === SessionTurnState.FinalAnswer;
    });
  });
});

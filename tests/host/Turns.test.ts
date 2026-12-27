import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent } from "@agent-harness/agent";
import type { AiAgentOptions } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { newSessionApprovalAsk } from "@agent-harness/sessions/records/ApprovalAsk";
import { requestTakenBy } from "@agent-harness/sessions/records/Request";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { TurnWakeups } from "@agent-harness/sessions/services";
import { updateSessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";
import { ScriptedGenerator, answer, toolCall } from "../agent/EngineSupport";
import { runtimeWithRuns } from "../agent/harnessSupport";

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const dirs: string[] = [];
const hosts: IHost[] = [];

class GatedModel extends ScriptedGenerator {
  private open: () => void = () => undefined;
  private markReached: () => void = () => undefined;
  private readonly gate = new Promise<void>((resolve) => (this.open = resolve));
  readonly reached = new Promise<void>((resolve) => (this.markReached = resolve));

  release(): void {
    this.open();
  }

  override async generate(context: Parameters<ScriptedGenerator["generate"]>[0]): ReturnType<ScriptedGenerator["generate"]> {
    this.markReached();
    await this.gate;
    return super.generate(context);
  }

  override async *stream(context: Parameters<ScriptedGenerator["stream"]>[0]): ReturnType<ScriptedGenerator["stream"]> {
    this.markReached();
    await this.gate;
    yield* super.stream(context);
  }
}

/** Wakeups whose poke can be swallowed, so the turn takes no answer before the test says so. */
class MutedWakeups extends TurnWakeups {
  muted = true;

  override poke(turnId: string): boolean {
    return this.muted ? false : super.poke(turnId);
  }
}

async function open(model: ScriptedGenerator, options: HostOptions = {}, extra: Partial<AiAgentOptions> = {}): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-turns-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: model, commit, ...extra })),
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false },
    ...options,
  });
  hosts.push(host);
  return host;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

async function until(check: () => Promise<boolean>, what: string, timeoutMs = 20_000): Promise<void> {
  const stop = Date.now() + timeoutMs;
  while (Date.now() < stop) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`STALE: ${what}`);
}

async function stateOf(host: IHost, sessionId: string, turnId: string): Promise<string> {
  return (await host.getTurn({ caller: ann, sessionId, turnId })).turn.state;
}

async function started(host: IHost, message = "hi") {
  const { session } = await host.createSession({ caller: ann });
  const out = await host.startTurn({ caller: ann, sessionId: session.id, message });
  return { sessionId: session.id, turnId: out.turn!.id, out };
}

describe("turns: start, follow, read", () => {
  test("start answers at once, the turn runs in the host, and follow yields its lines to feed.end", async () => {
    const model = new GatedModel(answer("done"));
    const host = await open(model, { following: true });
    const { sessionId, turnId, out } = await started(host);
    expect(out).toMatchObject({ queued: false, created: true, turn: { state: "pending" } });
    await model.reached;
    const lines = (async () => {
      const seen: Record<string, unknown>[] = [];
      for await (const line of host.followTurn({ caller: ann, sessionId, turnId })) {
        seen.push(line.e);
      }
      return seen;
    })();
    model.release();
    const seen = await lines;
    expect(seen.at(-1)).toMatchObject({ kind: "feed.end", state: "final_answer" });
    expect(seen.length).toBeGreaterThan(2);
    expect(seen.find((e) => e["kind"] === "turn.ended")).toMatchObject({ state: "final_answer" });
    expect(seen.at(-1)?.["seq"]).toBe(seen.at(-2)?.["seq"]);
    expect((await host.getTurn({ caller: ann, sessionId, turnId })).messages.length).toBeGreaterThan(1);
    expect((await host.listTurns({ caller: ann, sessionId })).items.map((turn) => turn.id)).toEqual([turnId]);
  });

  test("without `following`, a turn that is running cannot be followed: no_live_feed", async () => {
    const model = new GatedModel(answer("done"));
    const host = await open(model);
    const { sessionId, turnId } = await started(host);
    await model.reached;
    const attempt = host.followTurn({ caller: ann, sessionId, turnId })[Symbol.asyncIterator]().next();
    await expect(attempt).rejects.toMatchObject({ code: "no_live_feed" });
    model.release();
  });

  test("a message sent while a turn runs is queued; it is listed, withdrawn, and never runs", async () => {
    const model = new GatedModel(answer("one"), answer("two"));
    const host = await open(model);
    const { sessionId } = await started(host);
    await model.reached;
    const second = await host.startTurn({ caller: ann, sessionId, message: "later" });
    expect(second).toMatchObject({ queued: true, turn: null, waitingOn: { queueDepth: 1 } });
    expect(await host.listQueue({ caller: ann, sessionId })).toMatchObject({ depth: 1, items: [{ id: second.request.id }] });
    expect(await host.withdrawRequest({ caller: ann, sessionId, requestId: second.request.id })).toMatchObject({ withdrawn: true });
    model.release();
    await until(async () => (await host.listTurns({ caller: ann, sessionId })).items.every((turn) => turn.state === "final_answer"), "the turn ends");
    expect((await host.listTurns({ caller: ann, sessionId })).items).toHaveLength(1);
  });

  test("a queued message becomes the next turn when the running one ends, and runs without a second call", async () => {
    const model = new GatedModel(answer("one"), answer("two"));
    const host = await open(model);
    const { sessionId } = await started(host);
    await model.reached;
    await host.startTurn({ caller: ann, sessionId, message: "then this" });
    model.release();
    await until(async () => {
      const items = (await host.listTurns({ caller: ann, sessionId })).items;
      return items.length === 2 && items.every((turn) => turn.state === "final_answer");
    }, "the queued message runs");
    const first = await host.listTurns({ caller: ann, sessionId, limit: 1 });
    expect(first.nextAfterDepth).toBe(1);
    const second = await host.listTurns({ caller: ann, sessionId, limit: 1, afterDepth: first.nextAfterDepth! });
    expect(second.items.map(turn => turn.depth)).toEqual([2]);
    expect(second.nextAfterDepth).toBeNull();
  });
});

describe("the queue editor through the host", () => {
  test("a held queue waits for the edit; the commit changes the text in place and the turn it releases runs on its own", async () => {
    const model = new GatedModel(answer("one"), answer("two"));
    const host = await open(model);
    const { sessionId } = await started(host);
    await model.reached;
    const queued = await host.startTurn({ caller: ann, sessionId, message: "later" });
    const requestId = queued.request.id;
    const { leaseId } = await host.beginQueueEdit({ caller: ann, sessionId, requestId });
    expect((await host.listQueue({ caller: ann, sessionId })).lease).toMatchObject({ requestId, holder: "ann" });
    model.release();
    await until(async () => (await host.listTurns({ caller: ann, sessionId })).items.every((turn) => turn.state === "final_answer"), "the first turn ends");
    expect((await host.listTurns({ caller: ann, sessionId })).items).toHaveLength(1);
    const done = await host.commitQueueEdit({ caller: ann, sessionId, requestId, leaseId, message: "later, edited" });
    expect(done.request.id).toBe(requestId);
    await until(async () => (await host.listTurns({ caller: ann, sessionId })).items.length === 2, "the released queue runs");
  });
});

describe("one unit of work on libSQL: a running turn beside other requests", () => {
  test("list, get and queue calls, and one that fails, finish while the turn runs, and the turn is whole afterwards", async () => {
    const model = new GatedModel(answer("done"));
    const host = await open(model);
    expect(host.describe().concurrentUnits).toBe(false);
    const { sessionId, turnId } = await started(host);
    await model.reached;
    await until(async () => (await stateOf(host, sessionId, turnId)) === "running", "the turn runs");
    const beside = await Promise.allSettled([
      host.listTurns({ caller: ann, sessionId }),
      host.listQueue({ caller: ann, sessionId }),
      host.getTurn({ caller: ann, sessionId, turnId: "no-such-turn" }),
      host.listWaiting({ caller: ann }),
      host.getTurn({ caller: ann, sessionId, turnId }),
    ]);
    expect(beside.map((result) => result.status)).toEqual(["fulfilled", "fulfilled", "rejected", "fulfilled", "fulfilled"]);
    expect((beside[2] as PromiseRejectedResult).reason).toMatchObject({ code: "turn_not_found" });
    model.release();
    await until(async () => (await stateOf(host, sessionId, turnId)) === "final_answer", "the turn ends");
    const whole = await host.getTurn({ caller: ann, sessionId, turnId });
    const roles = whole.messages.map((stored) => String(stored.message.role));
    expect(roles).toContain("user");
    expect(roles).toContain("assistant");
  });
});

describe("one unit of work on libSQL: reading a turn from the moment it starts", () => {
  test("reads of the turn while it is claimed and closed do not undo its writes: it ends final_answer, not pending", async () => {
    const host = await open(new ScriptedGenerator(answer("ok")));
    const { sessionId, turnId } = await started(host);
    const seen = new Set<string>();
    await until(async () => (seen.add(await stateOf(host, sessionId, turnId)), seen.has("final_answer")), `the turn ends (saw ${[...seen].join(", ")})`);
  });
});

describe("turns: cancel and steer", () => {
  test("cancel of a running turn marks it, is idempotent, and the turn ends canceled", async () => {
    const model = new GatedModel(toolCall("echo", { input: { text: "x" } }), answer("never"));
    const host = await open(model, {}, { tools: runtimeWithRuns().runtime });
    const { sessionId, turnId } = await started(host);
    await model.reached;
    await until(async () => (await stateOf(host, sessionId, turnId)) === "running", "the turn runs");
    expect(await host.cancelTurn({ caller: ann, sessionId, turnId })).toMatchObject({ changed: true, cancelling: true });
    expect(await host.cancelTurn({ caller: ann, sessionId })).toMatchObject({ cancelling: true });
    await new Promise((resolve) => setTimeout(resolve, 400));
    model.release();
    await until(async () => (await stateOf(host, sessionId, turnId)) !== "running", "the turn ends");
    expect(await stateOf(host, sessionId, turnId)).toBe("canceled");
    expect(await host.cancelTurn({ caller: ann, sessionId, turnId })).toMatchObject({ changed: false, cancelling: false });
  });

  test("a steer with no turn running is the next message: its turn runs", async () => {
    const host = await open(new ScriptedGenerator(answer("ok")));
    const { session } = await host.createSession({ caller: ann });
    const out = await host.steer({ caller: ann, sessionId: session.id, message: "by the way" });
    expect(out.turn?.state).toBe("pending");
    await until(async () => (await stateOf(host, session.id, out.turn!.id)) === "final_answer", "the turn ends");
  });

  test("a steer commits while the model waits and is applied by the active turn", async () => {
    const model = new GatedModel(toolCall("echo", { input: { text: "x" } }), answer("done"));
    const host = await open(model, {}, { tools: runtimeWithRuns().runtime });
    const { sessionId, turnId } = await started(host);
    await model.reached;
    try {
      const steered = await host.steer({ caller: ann, sessionId, message: "current turn steer", whenIdle: "refuse" });
      expect(steered.request.sessionId).toBe(sessionId);
      await until(async () => host.withEnv(async env => {
        const request = await env.uow.requests.get(steered.request.id);
        return request !== null && requestTakenBy(request) === turnId;
      }), "the active journal takes the steer while the model waits");
      model.release();
      await until(async () => (await stateOf(host, sessionId, turnId)) === "final_answer", "the steered turn ends");
      const request = await host.withEnv(async env => await env.uow.requests.get(steered.request.id));
      expect(request?.appliedToTurnId).toBe(turnId);
    } finally {
      model.release();
    }
  });
});

describe("turns: asks and answers", () => {
  const tools = () => {
    const { runtime, ran } = runtimeWithRuns();
    return { runtime, ran };
  };

  test("a suspended turn is listed as waiting for its owner only; the answer resumes it in the host; asking twice is refused", async () => {
    const { runtime, ran } = tools();
    const host = await open(new ScriptedGenerator(toolCall("note", { input: { text: "hi" } }), answer("Saved.")), {}, { tools: runtime, settings: { wait: { suspend: true } } });
    const { sessionId, turnId } = await started(host, "note it");
    await until(async () => (await stateOf(host, sessionId, turnId)) === "awaiting_input", "the turn suspends");
    expect((await host.listWaiting({ caller: ann })).items).toMatchObject([{ sessionId, turnId, kind: "approval", askId: "approve:tu-1", tool: "note", turnState: "awaiting_input" }]);
    expect((await host.listWaiting({ caller: bob })).items).toEqual([]);
    expect(await host.answerTurn({ caller: ann, sessionId, turnId, askId: "approve:tu-1", approved: true })).toEqual({ held: false, requestId: null });
    await until(async () => (await stateOf(host, sessionId, turnId)) === "final_answer", "the turn resumes");
    expect(ran).toEqual(["note:hi"]);
    expect((await host.listWaiting({ caller: ann })).items).toEqual([]);
    await expect(host.answerTurn({ caller: ann, sessionId, turnId, askId: "approve:tu-1", approved: true })).rejects.toMatchObject({ code: "not_awaiting" });
  });

  test("a turn that holds a call is listed with its tool and input; the answer reaches it through the store", async () => {
    const { runtime, ran } = tools();
    const host = await open(new ScriptedGenerator(toolCall("note", { input: { text: "hi" } }), answer("Saved.")), {}, { tools: runtime });
    const { sessionId, turnId } = await started(host, "note it");
    await until(async () => (await stateOf(host, sessionId, turnId)) === "awaiting_approval", "the turn holds the call");
    expect((await host.listWaiting({ caller: ann })).items).toMatchObject([{ turnId, kind: "approval", askId: "approve:tu-1", tool: "note", input: { text: "hi" }, turnState: "awaiting_approval" }]);
    const given = await host.answerTurn({ caller: ann, sessionId, turnId, askId: "approve:tu-1", approved: true });
    expect(given.held).toBe(true);
    await until(async () => (await stateOf(host, sessionId, turnId)) === "final_answer", "the hold is answered");
    expect(ran).toEqual(["note:hi"]);
  });

  describe("a turn that holds the question tool", () => {
    const asking = () => new ScriptedGenerator(toolCall("ask_user_question", { input: { title: "Pick one", description: "", questions: [{ id: "q1", title: "Which?", options: [{ id: "a", title: "A" }] }] } }), answer("Thanks."));

    const holding = async () => {
      const host = await open(asking());
      const { sessionId, turnId } = await started(host, "ask me");
      await until(async () => (await stateOf(host, sessionId, turnId)) === "awaiting_approval", "the turn holds the question");
      return { host, sessionId, turnId };
    };

    test("it is listed as a question with the ask id of the question, not as an approval of the tool", async () => {
      const { host, turnId } = await holding();
      expect((await host.listWaiting({ caller: ann })).items).toMatchObject([{ turnId, kind: "question", askId: "ask:tu-1", title: "Pick one", input: { questions: [{ id: "q1", title: "Which?" }] } }]);
    });

    test("an approval sent for it is refused, because it matches no ask, and the turn keeps waiting", async () => {
      const { host, sessionId, turnId } = await holding();
      await expect(host.answerTurn({ caller: ann, sessionId, turnId, askId: "approve:tu-1", approved: true })).rejects.toMatchObject({ code: "invalid_answer" });
      expect(await stateOf(host, sessionId, turnId)).toBe("awaiting_approval");
    });

    const slowly = async (options: HostOptions) => {
      const host = await open(asking(), { polling: { cancelSeconds: 30, heartbeatSeconds: 30 }, ...options });
      const { sessionId, turnId } = await started(host, "ask me");
      await until(async () => (await stateOf(host, sessionId, turnId)) === "awaiting_approval", "the turn holds the question");
      return { host, sessionId, turnId };
    };

    test("once answered it is no longer listed as waiting, before the turn polls for the answer", async () => {
      const wakeups = new MutedWakeups();
      const { host, sessionId, turnId } = await slowly({ wakeups });
      expect((await host.listWaiting({ caller: ann })).items).toMatchObject([{ turnId, askId: "ask:tu-1" }]);
      expect((await host.answerTurn({ caller: ann, sessionId, turnId, askId: "ask:tu-1", replies: [{ questionId: "q1", chosen: ["a"] }] })).held).toBe(true);
      expect((await host.listWaiting({ caller: ann })).items).toEqual([]);
      expect(await stateOf(host, sessionId, turnId)).toBe("awaiting_approval");
      wakeups.muted = false;
      wakeups.poke(turnId);
      await until(async () => (await stateOf(host, sessionId, turnId)) === "final_answer", "the turn takes the answer once poked");
    });

    test("the answer wakes the held turn at once, without waiting for the poll interval", async () => {
      const { host, sessionId, turnId } = await slowly({});
      const from = Date.now();
      await host.answerTurn({ caller: ann, sessionId, turnId, askId: "ask:tu-1", replies: [{ questionId: "q1", chosen: ["a"] }] });
      await until(async () => (await stateOf(host, sessionId, turnId)) === "final_answer", "the question is answered");
      expect(Date.now() - from).toBeLessThan(5000);
      expect((await host.listWaiting({ caller: ann })).items).toEqual([]);
    });

    test("its own answer reaches it and the turn goes on", async () => {
      const { host, sessionId, turnId } = await holding();
      const given = await host.answerTurn({ caller: ann, sessionId, turnId, askId: "ask:tu-1", replies: [{ questionId: "q1", chosen: ["a"] }] });
      expect(given.held).toBe(true);
      await until(async () => (await stateOf(host, sessionId, turnId)) === "final_answer", "the question is answered");
    });
  });

  test("a declined ask carries no approval: refused invalid_answer before anything is written", async () => {
    const host = await open(new ScriptedGenerator(answer("x")));
    const { session } = await host.createSession({ caller: ann });
    await expect(host.answerTurn({ caller: ann, sessionId: session.id, turnId: "t", askId: "a", outcome: "declined", approved: true })).rejects.toMatchObject({ code: "invalid_answer" });
  });

  test("waiting pages by turns with a cursor", async () => {
    const { runtime } = tools();
    const host = await open(new ScriptedGenerator(toolCall("note", { input: { text: "hi" } })), {}, { tools: runtime, settings: { wait: { suspend: true } } });
    const first = await started(host);
    const second = await started(host);
    for (const one of [first, second]) {
      await until(async () => (await stateOf(host, one.sessionId, one.turnId)) === "awaiting_input", "a turn suspends");
    }
    const page = await host.listWaiting({ caller: ann, limit: 1 });
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBe("1");
    expect((await host.listWaiting({ caller: ann, limit: 1, cursor: page.nextCursor })).items[0]?.turnId).not.toBe(page.items[0]?.turnId);
    await expect(host.listWaiting({ caller: ann, cursor: "x" })).rejects.toMatchObject({ code: "invalid_cursor" });
  });
});

describe("approvals: the asks a sub-agent raised at the root", () => {
  test("list, answer once, and the coded refusals", async () => {
    const host = await open(new ScriptedGenerator(answer("x")));
    const { sessionId, turnId } = await started(host);
    await until(async () => (await stateOf(host, sessionId, turnId)) === "final_answer", "the turn ends");
    await host.withEnv(async (env) => {
      await env.uow.approvalAsks.add(
        newSessionApprovalAsk({ askId: "approve:sub-1", rootSessionId: sessionId, raisedSessionId: sessionId, raisedTurnId: turnId, path: [sessionId], tool: "note", createdAt: new Date() }),
      );
    });
    expect((await host.listPendingApprovals({ caller: ann, sessionId })).map((ask) => ask.askId)).toEqual(["approve:sub-1"]);
    await expect(host.answerApproval({ caller: ann, sessionId, askId: "approve:sub-1" })).rejects.toMatchObject({ code: "approval_needs_answer" });
    await expect(host.answerApproval({ caller: ann, sessionId, askId: "approve:sub-1", outcome: "declined", approved: true })).rejects.toMatchObject({ code: "invalid_answer" });
    const given = await host.answerApproval({ caller: ann, sessionId, askId: "approve:sub-1", outcome: "declined", reason: "not now" });
    expect(given.answer).toMatchObject({ outcome: "declined", reason: "not now", by: "ann" });
    expect(given.ask.state).toBe("answered");
    await expect(host.answerApproval({ caller: ann, sessionId, askId: "approve:sub-1", approved: true })).rejects.toMatchObject({ code: "not_pending" });
    await expect(host.answerApproval({ caller: ann, sessionId, askId: "approve:none", approved: true })).rejects.toMatchObject({ code: "ask_not_found" });
    expect(await host.listPendingApprovals({ caller: ann, sessionId })).toEqual([]);
  });
});

describe("turns and approvals: another caller, and the coded refusals", () => {
  test.each([
    ["startTurn", (host: IHost, sessionId: string) => host.startTurn({ caller: bob, sessionId, message: "hi" })],
    ["steer", (host: IHost, sessionId: string) => host.steer({ caller: bob, sessionId, message: "hi" })],
    ["cancelTurn", (host: IHost, sessionId: string) => host.cancelTurn({ caller: bob, sessionId })],
    ["listTurns", (host: IHost, sessionId: string) => host.listTurns({ caller: bob, sessionId })],
    ["getTurn", (host: IHost, sessionId: string) => host.getTurn({ caller: bob, sessionId, turnId: "t" })],
    ["listQueue", (host: IHost, sessionId: string) => host.listQueue({ caller: bob, sessionId })],
    ["withdrawRequest", (host: IHost, sessionId: string) => host.withdrawRequest({ caller: bob, sessionId, requestId: "r" })],
    ["promoteRequest", (host: IHost, sessionId: string) => host.promoteRequest({ caller: bob, sessionId, requestId: "r" })],
    ["beginQueueEdit", (host: IHost, sessionId: string) => host.beginQueueEdit({ caller: bob, sessionId, requestId: "r" })],
    ["commitQueueEdit", (host: IHost, sessionId: string) => host.commitQueueEdit({ caller: bob, sessionId, requestId: "r", leaseId: "l", message: "m" })],
    ["cancelQueueEdit", (host: IHost, sessionId: string) => host.cancelQueueEdit({ caller: bob, sessionId, requestId: "r", leaseId: "l" })],
    ["answerTurn", (host: IHost, sessionId: string) => host.answerTurn({ caller: bob, sessionId, turnId: "t", askId: "a", approved: true })],
    ["getFeedback", (host: IHost, sessionId: string) => host.getFeedback({ caller: bob, sessionId, turnId: "t" })],
    ["listPendingApprovals", (host: IHost, sessionId: string) => host.listPendingApprovals({ caller: bob, sessionId })],
    ["answerApproval", (host: IHost, sessionId: string) => host.answerApproval({ caller: bob, sessionId, askId: "a", approved: true })],
  ])("%s on another caller's session is session_not_found", async (_name, call) => {
    const host = await open(new ScriptedGenerator(answer("x")));
    const { session } = await host.createSession({ caller: ann });
    await expect(call(host, session.id)).rejects.toMatchObject({ code: "session_not_found" });
  });

  test("follow of another caller's session is session_not_found", async () => {
    const host = await open(new ScriptedGenerator(answer("x")));
    const { sessionId, turnId } = await started(host);
    await expect(host.followTurn({ caller: bob, sessionId, turnId })[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: "session_not_found" });
  });

  test.each([
    ["steer next_turn", (host: IHost, sessionId: string) => host.steer({ caller: ann, sessionId, message: "x", mode: "next_turn" as never }), "not_a_steer"],
    ["steer with nothing running and whenIdle refuse", (host: IHost, sessionId: string) => host.steer({ caller: ann, sessionId, message: "x", whenIdle: "refuse" }), "not_running"],
    ["get of a turn that is not there", (host: IHost, sessionId: string) => host.getTurn({ caller: ann, sessionId, turnId: "t" }), "turn_not_found"],
    ["cancel of a turn that is not there", (host: IHost, sessionId: string) => host.cancelTurn({ caller: ann, sessionId, turnId: "t" }), "turn_not_found"],
    ["withdraw of a request that is not there", (host: IHost, sessionId: string) => host.withdrawRequest({ caller: ann, sessionId, requestId: "r" }), "request_not_found"],
    ["queue with limit 0", (host: IHost, sessionId: string) => host.listQueue({ caller: ann, sessionId, limit: 0 }), "invalid_limit"],
    ["answer of a turn that is not there", (host: IHost, sessionId: string) => host.answerTurn({ caller: ann, sessionId, turnId: "t", askId: "a", approved: true }), "turn_not_found"],
    ["feedback of a turn that is not there", (host: IHost, sessionId: string) => host.getFeedback({ caller: ann, sessionId, turnId: "t" }), "turn_not_found"],
    ["settings that are not settings", (host: IHost, sessionId: string) => host.startTurn({ caller: ann, sessionId, message: "x", settings: { model: 1 } as never }), "invalid_input"],
    ["a message that is not a user's", (host: IHost, sessionId: string) => host.startTurn({ caller: ann, sessionId, message: { id: null, role: "assistant", content: [] } as never }), "not_a_user_message"],
  ])("%s is %s", async (_name, call, code) => {
    const host = await open(new ScriptedGenerator(answer("x")));
    const { session } = await host.createSession({ caller: ann });
    await expect(call(host, session.id)).rejects.toMatchObject({ code });
  });
});

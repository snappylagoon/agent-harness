import { describe, expect, test } from "bun:test";

import { AiAgent } from "@agent-harness/agent/Agent";
import { HookDispatcher, HookEvent } from "@agent-harness/agent";
import type { HookPayload } from "@agent-harness/agent";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import { SessionEventKind } from "@agent-harness/sessions/Events";
import { MemoryTurnFeed } from "@agent-harness/sessions/Feed";
import { SessionTurnState, newSessionType, newSessionTypeSettings } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { executeTurn, startTurn } from "@agent-harness/sessions/services/SessionTurns";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";
import { ann, sourceOf } from "./ServicesCSupport";

const EVERY_TURN_CHECKPOINT = {
  operations: {
    summaries: { operations: { session: { options: { every_turns: 1 } } } },
    memory: { enabled: true, operations: { extract: { enabled: true } } },
  },
};

function wrapUow(
  uow: ISessionUnitOfWork,
  hooks: {
    readonly onMessagesOfTurns?: () => void;
    readonly onCommit?: () => Promise<void>;
  },
): ISessionUnitOfWork {
  const messages = new Proxy(uow.messages, {
    get(target, prop, receiver) {
      if (prop === "ofTurns" && hooks.onMessagesOfTurns !== undefined) {
        return async (...args: Parameters<typeof target.ofTurns>) => {
          hooks.onMessagesOfTurns!();
          return await target.ofTurns(...args);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return new Proxy(uow, {
    get(target, prop, receiver) {
      if (prop === "messages") {
        return messages;
      }
      if (prop === "commit" && hooks.onCommit !== undefined) {
        return async () => {
          await target.commit();
          await hooks.onCommit!();
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("turn boot & close ordering", () => {
  test("turn.claimed is emitted before history hydration and turnWorkflow prep", async () => {
    const made = fresh();
    const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
    await made.uow.commit();

    const order: string[] = [];
    const feed = new MemoryTurnFeed();
    const originalPublisher = feed.publisher.bind(feed);
    feed.publisher = (turnId) => {
      const inner = originalPublisher(turnId);
      return (event) => {
        if (event.kind === SessionEventKind.TurnClaimed || event.kind === SessionEventKind.TurnPrepared) {
          order.push(`feed:${event.kind}`);
        }
        return inner(event);
      };
    };

    const uow = wrapUow(made.uow, {
      onMessagesOfTurns: () => {
        order.push("hydrate:messages.ofTurns");
      },
    });

    const env = createSessionEnv({
      uow,
      clock: made.clock,
      agents: sourceOf(new ScriptedGenerator(answer("first"), answer("second")), { clock: made.clock }),
      heartbeatSeconds: 0,
      feed,
      turnWorkflow: async () => {
        order.push("workflow:init");
        return null;
      },
    });

    await generate(env, { caller: ann, sessionId: seeded.session.id, message: "turn 1" });

    const pending = await startTurn(env, { caller: ann, sessionId: seeded.session.id, message: "turn 2" });
    await made.uow.commit();
    order.length = 0;

    await executeTurn(env, { turnId: pending.turn.id, worker: "w-1" });

    const claimedAt = order.indexOf("feed:turn.claimed");
    const hydrateAt = order.indexOf("hydrate:messages.ofTurns");
    const workflowAt = order.indexOf("workflow:init");
    const preparedAt = order.indexOf("feed:turn.prepared");

    expect(claimedAt).toBeGreaterThanOrEqual(0);
    expect(hydrateAt).toBeGreaterThan(claimedAt);
    expect(workflowAt).toBeGreaterThan(claimedAt);
    expect(preparedAt).toBeGreaterThan(workflowAt);
  });

  test("uow.commit and feed.end happen before checkpoint inspection, workflow.finish, and startFacts", async () => {
    const made = fresh();
    await made.uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
    await made.uow.sessionTypes.addSettings(
      newSessionTypeSettings({ sessionType: "chat", version: 1, config: EVERY_TURN_CHECKPOINT as never, runtime: { graph: "chat", harness: null } }),
    );
    const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
    await made.uow.commit();

    const order: string[] = [];
    const feed = new MemoryTurnFeed();
    const originalEnd = feed.end.bind(feed);
    feed.end = (turnId, state) => {
      order.push(`feed.end:${state}`);
      return originalEnd(turnId, state);
    };

    const uow = wrapUow(made.uow, {
      onCommit: async () => {
        const current = await made.uow.turns.onTimeline(seeded.timeline.id);
        const latest = current.at(-1);
        if (latest?.state === SessionTurnState.FinalAnswer) {
          order.push("uow.commit:final_answer");
        }
      },
    });

    const env = createSessionEnv({
      uow,
      clock: made.clock,
      agents: sourceOf(new ScriptedGenerator(answer("all set")), { clock: made.clock }),
      heartbeatSeconds: 0,
      feed,
      startCheckpoint: () => {
        order.push("checkpoint:start");
      },
      startFacts: () => {
        order.push("facts:start");
      },
      turnWorkflow: async () => ({
        prepare: async () => null,
        finish: async () => {
          order.push("workflow:finish");
        },
      }),
    });

    await generate(env, { caller: ann, sessionId: seeded.session.id, message: "hello" });

    const commitAt = order.indexOf("uow.commit:final_answer");
    const feedEndAt = order.indexOf("feed.end:final_answer");
    const checkpointAt = order.indexOf("checkpoint:start");
    const workflowFinishAt = order.indexOf("workflow:finish");
    const factsAt = order.indexOf("facts:start");

    expect(commitAt).toBeGreaterThanOrEqual(0);
    expect(feedEndAt).toBeGreaterThan(commitAt);
    expect(checkpointAt).toBeGreaterThan(feedEndAt);
    expect(workflowFinishAt).toBeGreaterThan(feedEndAt);
    expect(factsAt).toBeGreaterThan(feedEndAt);
  });
});

describe("post-commit turn_finished and turn_failed hook notifications", () => {
  test("session turn_finished notification observes committed final_answer state in DB", async () => {
    const made = fresh();
    const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
    await made.uow.commit();

    const dispatcher = new HookDispatcher();
    const observations: { payload: HookPayload; dbState: SessionTurnState | null; commitSeen: boolean }[] = [];
    let finalCommitDone = false;

    const uow = wrapUow(made.uow, {
      onCommit: async () => {
        const turns = await made.uow.turns.onTimeline(seeded.timeline.id);
        if (turns.at(-1)?.state === SessionTurnState.FinalAnswer) {
          finalCommitDone = true;
        }
      },
    });

    dispatcher.register({
      id: "observe_turn_finished",
      event: HookEvent.Notification,
      handler: async (payload) => {
        const turnId = payload["turn_id"];
        const dbState = typeof turnId === "string" ? await made.uow.turns.stateOf(turnId) : null;
        observations.push({ payload, dbState, commitSeen: finalCommitDone });
      },
    });

    const env = createSessionEnv({
      uow,
      clock: made.clock,
      agents: sourceOf(new ScriptedGenerator(answer("done")), { clock: made.clock }),
      heartbeatSeconds: 0,
      hooks: dispatcher,
    });

    let turnId = "";
    for await (const item of generate(env, {
      caller: ann,
      sessionId: seeded.session.id,
      message: "say done",
      metadata: { origin_session_id: "lead-session-1" },
    })) {
      if (typeof item === "object" && item !== null && "turn" in item) {
        turnId = (item as { turn: { id: string } }).turn.id;
      }
    }
    await dispatcher.idle(turnId, 2000);

    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      dbState: SessionTurnState.FinalAnswer,
      commitSeen: true,
      payload: {
        event: HookEvent.Notification,
        kind: "turn_finished",
        title: "Turn finished",
        state: SessionTurnState.FinalAnswer,
        session_id: seeded.session.id,
        tenant: "acme",
        turn_id: turnId,
        origin_session_id: "lead-session-1",
      },
    });
  });

  test("session turn_failed notification observes committed failed state in DB", async () => {
    const made = fresh();
    const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
    await made.uow.commit();

    const dispatcher = new HookDispatcher();
    const observations: { payload: HookPayload; dbState: SessionTurnState | null; commitSeen: boolean }[] = [];
    let failedCommitDone = false;

    const uow = wrapUow(made.uow, {
      onCommit: async () => {
        const turns = await made.uow.turns.onTimeline(seeded.timeline.id);
        if (turns.at(-1)?.state === SessionTurnState.Failed) {
          failedCommitDone = true;
        }
      },
    });

    dispatcher.register({
      id: "observe_turn_failed",
      event: HookEvent.Notification,
      handler: async (payload) => {
        const turnId = payload["turn_id"];
        const dbState = typeof turnId === "string" ? await made.uow.turns.stateOf(turnId) : null;
        observations.push({ payload, dbState, commitSeen: failedCommitDone });
      },
    });

    const boom = aiCallError({ kind: AiCallErrorKind.Request, code: "invalid_request", message: "boom", retryable: false });
    const env = createSessionEnv({
      uow,
      clock: made.clock,
      agents: sourceOf(new ScriptedGenerator(boom), { clock: made.clock }),
      heartbeatSeconds: 0,
      hooks: dispatcher,
    });

    let turnId = "";
    for await (const item of generate(env, { caller: ann, sessionId: seeded.session.id, message: "fail please" })) {
      if (typeof item === "object" && item !== null && "turn" in item) {
        turnId = (item as { turn: { id: string } }).turn.id;
      }
    }
    await dispatcher.idle(turnId, 2000);

    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      dbState: SessionTurnState.Failed,
      commitSeen: true,
      payload: {
        event: HookEvent.Notification,
        kind: "turn_failed",
        title: "Turn failed",
        state: SessionTurnState.Failed,
        session_id: seeded.session.id,
        tenant: "acme",
        turn_id: turnId,
        origin_session_id: null,
      },
    });
  });

  test("abandoned turn (agent error before close) also calls feed.end and emits turn_failed after commit", async () => {
    const made = fresh();
    const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
    await made.uow.commit();

    const dispatcher = new HookDispatcher();
    const order: string[] = [];
    const observations: { payload: HookPayload; dbState: SessionTurnState | null }[] = [];

    const feed = new MemoryTurnFeed();
    const originalEnd = feed.end.bind(feed);
    feed.end = (turnId, state) => {
      order.push(`feed.end:${state}`);
      return originalEnd(turnId, state);
    };

    const uow = wrapUow(made.uow, {
      onCommit: async () => {
        const turns = await made.uow.turns.onTimeline(seeded.timeline.id);
        if (turns.at(-1)?.state === SessionTurnState.Failed) {
          order.push("uow.commit:failed");
        }
      },
    });

    dispatcher.register({
      id: "observe_abandoned_failed",
      event: HookEvent.Notification,
      handler: async (payload) => {
        const turnId = payload["turn_id"];
        const dbState = typeof turnId === "string" ? await made.uow.turns.stateOf(turnId) : null;
        order.push("hook:turn_failed");
        observations.push({ payload, dbState });
      },
    });

    const env = createSessionEnv({
      uow,
      clock: made.clock,
      agents: {
        agentFor: async () => {
          throw new Error("agent setup crashed");
        },
      },
      heartbeatSeconds: 0,
      feed,
      hooks: dispatcher,
    });

    await expect((async () => await generate(env, { caller: ann, sessionId: seeded.session.id, message: "crash" }))()).rejects.toThrow("agent setup crashed");
    const turns = await made.uow.turns.onTimeline(seeded.timeline.id);
    const turnId = turns.at(-1)!.id;
    await dispatcher.idle(turnId, 2000);

    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      dbState: SessionTurnState.Failed,
      payload: {
        event: HookEvent.Notification,
        kind: "turn_failed",
        state: SessionTurnState.Failed,
        turn_id: turnId,
      },
    });
    const commitAt = order.indexOf("uow.commit:failed");
    const feedEndAt = order.indexOf("feed.end:failed");
    const hookAt = order.indexOf("hook:turn_failed");
    expect(commitAt).toBeGreaterThanOrEqual(0);
    expect(feedEndAt).toBeGreaterThan(commitAt);
    expect(hookAt).toBeGreaterThan(commitAt);
  });

  test("standalone AiAgent runs without session deferral still emit HookEvent.Notification", async () => {
    const agent = new AiAgent("standalone", { model: "test:m", client: new ScriptedGenerator(answer("standalone ok")) });
    const seen: HookPayload[] = [];
    agent.onHook(HookEvent.Notification, (payload) => void seen.push(payload));
    const response = await agent.request("hi", { hooks: { sessionId: "standalone-s1", tenant: "acme" } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(seen).toMatchObject([
      {
        event: HookEvent.Notification,
        kind: "turn_finished",
        title: "Turn finished",
        state: "completed",
        session_id: "standalone-s1",
        turn_id: response.id,
      },
    ]);
  });
});

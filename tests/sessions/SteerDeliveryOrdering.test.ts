import { describe, expect, test } from "bun:test";

import { AiAgent } from "@agent-harness/agent/Agent";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AcpClient, AcpHarness, GROK_DIALECT, type AcpClientOptions } from "@agent-harness/harnesses";
import { SessionJournal, newJournalPolicy } from "@agent-harness/sessions/Journal";
import {
  RequestAttemptState,
  SessionRequestDisposition,
  SessionRequestKind,
  SessionRequestState,
  SessionTurnState,
  TAKEN_BY,
  newSessionRequest,
  requestAttempt,
} from "@agent-harness/sessions/records/index";
import type { SessionRequest } from "@agent-harness/sessions/records/index";
import { createScriptedAcpPeer, step, type PeerStep } from "../../packages/acp/src/testing";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { START, ann, freshEnv, seedTurn, userMessage } from "./ServicesCSupport";

const INIT = { protocolVersion: 1, agentCapabilities: { loadSession: false }, authMethods: [{ id: "cached_token", name: "Cached token" }] };

const handshake: PeerStep[] = [
  step.expect("initialize", { protocolVersion: 1, clientCapabilities: { terminal: false } }, { reply: INIT }),
  step.expect("authenticate", { methodId: "cached_token" }, { reply: {} }),
  step.expect("session/new", { cwd: "/work" }, { reply: { sessionId: "sess1" } }),
];

const chunk = (text: string, messageId?: string): PeerStep =>
  step.notify("session/update", {
    sessionId: "sess1",
    update: {
      sessionUpdate: "agent_message_chunk",
      ...(messageId === undefined ? {} : { messageId }),
      content: { type: "text", text },
    },
  });

const promptStep = (label: string): PeerStep => step.expect("session/prompt", { sessionId: "sess1" }, { label });

const seenRequests = (peer: { readonly received: readonly unknown[] }, method: string): { readonly params?: unknown }[] =>
  peer.received.filter(
    (message): message is { readonly method: string; readonly params?: unknown } =>
      typeof message === "object" && message !== null && "method" in message && (message as { readonly method?: unknown }).method === method,
  );

const promptTexts = (peer: { readonly received: readonly unknown[] }): string[] =>
  seenRequests(peer, "session/prompt").map((request) => {
    const params = request.params as { readonly prompt?: readonly { readonly text?: string }[] } | undefined;
    return (params?.prompt ?? []).map((part) => part.text ?? "").join("");
  });

async function world(): Promise<{
  readonly uow: Awaited<ReturnType<typeof freshEnv>>["uow"];
  readonly session: Awaited<ReturnType<typeof freshEnv>>["session"];
  readonly timeline: Awaited<ReturnType<typeof freshEnv>>["timeline"];
  readonly turn: Awaited<ReturnType<typeof seedTurn>>;
  readonly requests: readonly [SessionRequest, SessionRequest];
  readonly journal: SessionJournal;
}> {
  const { uow, session, timeline } = await freshEnv(new ScriptedGenerator(answer("never")));
  const turn = await seedTurn(uow, session, timeline, 1, {
    state: SessionTurnState.Running,
    claimedBy: "w1",
    startedAt: START,
    lastEventAt: START,
  });
  const add = async (seq: number, text: string): Promise<SessionRequest> => {
    const request = newSessionRequest({
      sessionId: session.id,
      seq,
      content: userMessage(`steer-${seq}`, text),
      authorId: "ann",
      kind: SessionRequestKind.Steer,
      disposition: SessionRequestDisposition.Inject,
      options: { [TAKEN_BY]: turn.id },
    });
    await uow.requests.add(request);
    return request;
  };
  const first = await add(1, "first correction");
  const second = await add(2, "second correction");
  await uow.commit();
  const journal = new SessionJournal(uow, session, turn, newJournalPolicy());
  return { uow, session, timeline, turn, requests: [first, second], journal };
}

describe("R4: JournalSteerDelivery FIFO ordering with the ACP harness driver", () => {
  test("two taken steers are each applied once, in order, when the ACP harness acknowledges the first and reserves the second", async () => {
    const w = await world();
    const [first, second] = w.requests;
    const script: PeerStep[] = [
      ...handshake,
      promptStep("initial"),
      chunk("working", "prior-message"),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "cancelled" }, "initial"),
      promptStep("first"),
      chunk("first done", "fresh-first"),
      step.reply({ stopReason: "end_turn" }, "first"),
      promptStep("second"),
      chunk("second done", "fresh-second"),
      step.reply({ stopReason: "end_turn" }, "second"),
    ];
    const { peer, duplex } = createScriptedAcpPeer({ role: "agent", script });
    const harness = new AcpHarness({
      dialect: GROK_DIALECT,
      cwd: "/work",
      clientFactory: (options: AcpClientOptions) => AcpClient.over(duplex, options),
    });
    const agent = new AiAgent("agent", {
      model: "test:m",
      client: new ScriptedGenerator(answer("never")),
      harness,
      approver: async () => true,
      commit: w.journal.commit,
    });
    const run = agent.request("initial task", {
      caller: ann,
      turnId: w.turn.id,
      seq: 0,
      steerDelivery: w.journal.steerDelivery,
    });
    const applied: string[] = [];
    let injected = false;
    for await (const item of run) {
      if (!("kind" in item)) {
        continue;
      }
      if (item.kind === AiAgentEventKind.ModelRequested && !injected) {
        injected = true;
        run.inject(first.content, { by: ann, ref: first.id });
        run.inject(second.content, { by: ann, ref: second.id });
      }
      if (item.kind === AiAgentEventKind.ControlApplied && item.ref !== null) {
        applied.push(item.ref);
      }
    }
    await peer.done();
    await w.journal.flush();
    await w.uow.commit();

    expect(injected).toBe(true);
    expect(promptTexts(peer)).toEqual(["initial task", "first correction", "second correction"]);
    expect(applied).toEqual([first.id, second.id]);

    const afterFirst = (await w.uow.requests.get(first.id))!;
    const afterSecond = (await w.uow.requests.get(second.id))!;
    expect(afterFirst).toMatchObject({ state: SessionRequestState.Applied, appliedToTurnId: w.turn.id });
    expect(afterSecond).toMatchObject({ state: SessionRequestState.Applied, appliedToTurnId: w.turn.id });
    expect(requestAttempt(afterFirst)).toMatchObject({ state: RequestAttemptState.Applied });
    expect(requestAttempt(afterSecond)).toMatchObject({ state: RequestAttemptState.Applied });
    expect(afterFirst.appliedAt).not.toBeNull();
    expect(afterSecond.appliedAt).not.toBeNull();
    expect((afterFirst.appliedAt as Date).getTime()).toBeLessThanOrEqual((afterSecond.appliedAt as Date).getTime());
  }, 20_000);
});

import { describe, expect, it } from "bun:test";
import {
  AcpPermissionOptionKind,
  AcpPermissionOutcome,
  AcpSessionUpdateKind,
  AcpStopReason,
  type AcpRequestPermissionOutcome,
  type AcpSessionUpdate,
} from "../../packages/acp/src";
import {
  AcpAgentPhase,
  availableActions,
  IDLE_STATE,
  PROMPT_OPEN_MESSAGE,
  reduceSession,
  SessionEffectKind,
  SessionEventKind,
  TurnEndResultKind,
  type SessionEvent,
  type SessionState,
} from "../../packages/acp-agent/src";
import { AiTurnEnd } from "../../packages/agent/src/records/TurnEnd";
import { AiApprovalDuration } from "../../packages/core/src/ask/index";

const E = SessionEventKind;
const F = SessionEffectKind;
const update: AcpSessionUpdate = { sessionUpdate: AcpSessionUpdateKind.AgentMessageChunk, content: { type: "text", text: "x" } };
const toolCall = { toolCallId: "t1" };
const selected = (optionId: string): AcpRequestPermissionOutcome => ({ outcome: AcpPermissionOutcome.Selected, optionId });

const prompting: SessionState = { phase: AcpAgentPhase.Prompting, turnId: "T1", promptRequestId: 7 };
const waiting: SessionState = { phase: AcpAgentPhase.WaitingPermission, turnId: "T1", promptRequestId: 7, pendingAskId: "a1", permissionRequestId: 90 };
const canceling: SessionState = { phase: AcpAgentPhase.Canceling, turnId: "T1", promptRequestId: 7 };
const closed: SessionState = { phase: AcpAgentPhase.Closed };
const ended = (turnId = "T1"): SessionEvent => ({ kind: E.TurnEnded, turnId, end: AiTurnEnd.completed() });
const approval: SessionEvent = { kind: E.ApprovalRequested, turnId: "T1", askId: "a1", permissionRequestId: 90, toolCall };
const answered = (askId = "a1", outcome = selected(AcpPermissionOptionKind.AllowOnce)): SessionEvent => ({ kind: E.ClientAnswered, askId, outcome });
const stopAnswer = (stopReason: AcpStopReason) => ({ kind: F.AnswerPrompt, requestId: 7, answer: { kind: TurnEndResultKind.Stop, stopReason } });

describe("plan transition table", () => {
  const rows: ReadonlyArray<readonly [string, SessionState, SessionEvent, SessionState, unknown[]]> = [
    ["idle + prompt", IDLE_STATE, { kind: E.PromptReceived, requestId: 7 }, { phase: AcpAgentPhase.Prompting, turnId: null, promptRequestId: 7 }, [{ kind: F.StartTurn, promptRequestId: 7 }]],
    ["prompting + turn started", { ...prompting, turnId: null } as SessionState, { kind: E.TurnStarted, turnId: "T1" }, prompting, []],
    ["prompting + feed", prompting, { kind: E.FeedEvent, turnId: "T1", updates: [update] }, prompting, [{ kind: F.SendUpdate, update }]],
    ["prompting + approval", prompting, approval, waiting, [{ kind: F.RequestPermission, permissionRequestId: 90, askId: "a1", toolCall }]],
    ["waiting + answer", waiting, answered(), prompting, [{ kind: F.AnswerApproval, askId: "a1", approved: true, duration: AiApprovalDuration.Once }]],
    ["waiting + answer allow_always", waiting, answered("a1", selected(AcpPermissionOptionKind.AllowAlways)), prompting, [{ kind: F.AnswerApproval, askId: "a1", approved: true, duration: AiApprovalDuration.Session }]],
    ["waiting + answer cancelled", waiting, answered("a1", { outcome: AcpPermissionOutcome.Cancelled }), prompting, [{ kind: F.AnswerApproval, askId: "a1", approved: false, duration: AiApprovalDuration.Once }]],
    ["prompting + cancel", prompting, { kind: E.CancelReceived }, canceling, [{ kind: F.CancelTurn, turnId: "T1" }]],
    ["waiting + cancel", waiting, { kind: E.CancelReceived }, canceling, [{ kind: F.CancelPermissionRequest, permissionRequestId: 90 }, { kind: F.CancelTurn, turnId: "T1" }]],
    ["canceling + canceled end", canceling, { kind: E.TurnEnded, turnId: "T1", end: AiTurnEnd.canceled("user") }, IDLE_STATE, [stopAnswer(AcpStopReason.Cancelled)]],
    ["cancel race: completed end while canceling", canceling, ended(), IDLE_STATE, [stopAnswer(AcpStopReason.Cancelled)]],
    ["prompting + completed end", prompting, ended(), IDLE_STATE, [stopAnswer(AcpStopReason.EndTurn)]],
    ["waiting + completed end", waiting, ended(), IDLE_STATE, [{ kind: F.CancelPermissionRequest, permissionRequestId: 90 }, stopAnswer(AcpStopReason.EndTurn)]],
    ["prompting + canceled-by-other end", prompting, { kind: E.TurnEnded, turnId: "T1", end: AiTurnEnd.canceled("budget") }, IDLE_STATE, [stopAnswer(AcpStopReason.Cancelled)]],
    ["prompting + stdin closed", prompting, { kind: E.StdinClosed }, closed, [{ kind: F.CancelTurn, turnId: "T1" }]],
    ["waiting + stdin closed", waiting, { kind: E.StdinClosed }, closed, [{ kind: F.CancelTurn, turnId: "T1" }]],
    ["canceling + stdin closed", canceling, { kind: E.StdinClosed }, closed, []],
    ["idle + stdin closed", IDLE_STATE, { kind: E.StdinClosed }, closed, []],
  ];
  for (const [name, from, event, to, effects] of rows) {
    it(name, () => {
      const r = reduceSession(from, event);
      expect(r.state).toEqual(to);
      expect(r.effects).toEqual(effects as never);
    });
  }
});

describe("refused and dropped events", () => {
  const prompt: SessionEvent = { kind: E.PromptReceived, requestId: 8 };
  const refused = [{ kind: F.RefusePrompt, requestId: 8, message: PROMPT_OPEN_MESSAGE }];
  const dropped: ReadonlyArray<readonly [string, SessionState, SessionEvent]> = [
    ["feed of a stale turn", prompting, { kind: E.FeedEvent, turnId: "OLD", updates: [update] }],
    ["feed while canceling", canceling, { kind: E.FeedEvent, turnId: "T1", updates: [update] }],
    ["approval of a stale turn", prompting, { ...approval, turnId: "OLD" } as SessionEvent],
    ["approval while canceling", canceling, approval],
    ["second approval while waiting", waiting, { ...approval, askId: "a2", permissionRequestId: 91 } as SessionEvent],
    ["turn end of a stale turn", prompting, ended("OLD")],
    ["turn end of a stale turn while canceling", canceling, ended("OLD")],
    ["answer to an unknown ask", waiting, answered("zzz")],
    ["answer when nothing is pending (already answered)", prompting, answered()],
    ["answer while canceling", canceling, answered()],
    ["cancel in idle", IDLE_STATE, { kind: E.CancelReceived }],
    ["second cancel", canceling, { kind: E.CancelReceived }],
    ["turn end in idle", IDLE_STATE, ended()],
    ["suspended end while prompting", prompting, { kind: E.TurnEnded, turnId: "T1", end: { ...AiTurnEnd.completed(), status: "suspended" } as never }],
    ["second turn started", prompting, { kind: E.TurnStarted, turnId: "T2" }],
    ["prompt event after closed", closed, prompt],
    ["feed after closed", closed, { kind: E.FeedEvent, turnId: "T1", updates: [update] }],
    ["turn end after closed", closed, ended()],
    ["cancel after closed", closed, { kind: E.CancelReceived }],
  ];
  for (const [name, state, event] of dropped) {
    it(`drops: ${name}`, () => {
      expect(reduceSession(state, event)).toEqual({ state, effects: [] });
    });
  }
  for (const [name, state] of [["prompting", prompting], ["waiting_permission", waiting], ["canceling", canceling]] as const) {
    it(`refuses a second prompt while ${name}`, () => {
      expect(reduceSession(state, prompt)).toEqual({ state, effects: refused as never });
    });
  }
});

describe("failed ends and early cancel", () => {
  it("a failed non-refusal end answers the prompt with an error", () => {
    const end = AiTurnEnd.failed({ kind: "transport", code: "x", message: "down", retryable: false, partial: null });
    const r = reduceSession(prompting, { kind: E.TurnEnded, turnId: "T1", end });
    expect(r.state).toEqual(IDLE_STATE);
    expect(r.effects).toEqual([{ kind: F.AnswerPrompt, requestId: 7, answer: { kind: TurnEndResultKind.Error, message: "down" } }] as never);
  });

  it("a cancel before the turn id sends CancelTurn when the id arrives", () => {
    const early = reduceSession({ phase: AcpAgentPhase.Prompting, turnId: null, promptRequestId: 7 }, { kind: E.CancelReceived });
    expect(early.effects).toEqual([]);
    const r = reduceSession(early.state, { kind: E.TurnStarted, turnId: "T1" });
    expect(r.state).toEqual(canceling);
    expect(r.effects).toEqual([{ kind: F.CancelTurn, turnId: "T1" }]);
  });
});

describe("availableActions", () => {
  it("derives from the phase", () => {
    expect([IDLE_STATE, prompting, waiting, canceling, closed].map(availableActions)).toEqual([
      { prompt: true, cancel: false, answerPermission: false },
      { prompt: false, cancel: true, answerPermission: false },
      { prompt: false, cancel: true, answerPermission: true },
      { prompt: false, cancel: false, answerPermission: false },
      { prompt: false, cancel: false, answerPermission: false },
    ]);
  });
});

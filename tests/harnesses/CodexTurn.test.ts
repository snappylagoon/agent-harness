import { describe, expect, test } from "bun:test";
import { CodexEventKind, CodexPhase, IDLE, reduceTurn, type CodexTurnEvent, type CodexTurnState } from "@agent-harness/harnesses/codex/Turn";

const E = CodexEventKind;
const ready: CodexTurnState = { phase: CodexPhase.ThreadReady, threadId: "t" };
const running: CodexTurnState = { phase: CodexPhase.TurnRunning, threadId: "t", turnId: "u" };
const waiting: CodexTurnState = { phase: CodexPhase.AwaitingApproval, threadId: "t", turnId: "u", requestIds: ["a"] };
const interrupting: CodexTurnState = { phase: CodexPhase.Interrupting, threadId: "t", turnId: "u" };
const completed: CodexTurnState = { phase: CodexPhase.Completed, threadId: "t", turnId: "u" };
const failed: CodexTurnState = { phase: CodexPhase.Failed, reason: "x" };
const closed: CodexTurnState = { phase: CodexPhase.Closed };
const initializing: CodexTurnState = { phase: CodexPhase.Initializing };

const done = (turnId: string, status: "completed" | "interrupted" | "failed"): CodexTurnEvent => ({ kind: E.TurnCompleted, turnId, status });

const table: [string, CodexTurnState, CodexTurnEvent, CodexPhase, Partial<Record<string, unknown>>?][] = [
  ["idle spawns", IDLE, { kind: E.Spawned }, CodexPhase.Initializing],
  ["idle exits", IDLE, { kind: E.ProcessExited, code: 0 }, CodexPhase.Closed],
  ["idle ignores a stray delta", IDLE, { kind: E.Delta }, CodexPhase.Idle],
  ["initializing reads the thread", initializing, { kind: E.ThreadStarted, threadId: "t" }, CodexPhase.ThreadReady, { threadId: "t" }],
  ["initializing: the handshake itself changes nothing", initializing, { kind: E.Initialized }, CodexPhase.Initializing],
  ["initializing dies", initializing, { kind: E.ProcessExited, code: 1 }, CodexPhase.Failed],
  ["thread_ready starts the turn", ready, { kind: E.TurnStarted, turnId: "u" }, CodexPhase.TurnRunning, { turnId: "u" }],
  ["thread_ready fails", ready, { kind: E.TurnFailed, message: "m" }, CodexPhase.Failed, { reason: "m" }],
  ["running: facts change nothing", running, { kind: E.ItemStarted }, CodexPhase.TurnRunning],
  ["running: usage changes nothing", running, { kind: E.UsageUpdated }, CodexPhase.TurnRunning],
  ["running asks", running, { kind: E.ApprovalRequested, requestId: "a" }, CodexPhase.AwaitingApproval, { requestIds: ["a"] }],
  ["running is interrupted", running, { kind: E.InterruptRequested }, CodexPhase.Interrupting],
  ["running completes", running, done("u", "completed"), CodexPhase.Completed],
  ["running: the turn failed", running, done("u", "failed"), CodexPhase.Failed],
  ["running ignores another turn's end (stale)", running, done("other", "completed"), CodexPhase.TurnRunning],
  ["running: the process dies", running, { kind: E.ProcessExited, code: 2 }, CodexPhase.Failed],
  ["awaiting takes a second ask", waiting, { kind: E.ApprovalRequested, requestId: "b" }, CodexPhase.AwaitingApproval, { requestIds: ["a", "b"] }],
  ["awaiting: the last answer resumes", waiting, { kind: E.ApprovalAnswered, requestId: "a" }, CodexPhase.TurnRunning],
  ["awaiting: an answer to nothing is stale", waiting, { kind: E.ApprovalAnswered, requestId: "zzz" }, CodexPhase.AwaitingApproval, { requestIds: ["a"] }],
  ["awaiting is interrupted", waiting, { kind: E.InterruptRequested }, CodexPhase.Interrupting],
  ["awaiting: the process dies", waiting, { kind: E.ProcessExited, code: null }, CodexPhase.Failed],
  ["interrupting ends with the interrupted turn", interrupting, done("u", "interrupted"), CodexPhase.Completed],
  ["interrupting ignores another turn's end", interrupting, done("other", "interrupted"), CodexPhase.Interrupting],
  ["interrupting: the process is killed", interrupting, { kind: E.ProcessExited, code: null }, CodexPhase.Closed],
  ["completed closes on exit", completed, { kind: E.ProcessExited, code: 0 }, CodexPhase.Closed],
  ["completed ignores a late event", completed, { kind: E.Delta }, CodexPhase.Completed],
  ["failed stays failed on exit", failed, { kind: E.ProcessExited, code: 1 }, CodexPhase.Failed],
  ["closed stays closed", closed, { kind: E.Spawned }, CodexPhase.Closed],
];

describe("codex turn reducer", () => {
  for (const [name, state, event, phase, fields] of table) {
    test(name, () => {
      const next = reduceTurn(state, event);
      expect(next.phase).toBe(phase);
      if (fields) expect(next).toMatchObject(fields);
    });
  }
});

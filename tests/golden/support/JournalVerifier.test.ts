import { describe, expect, test } from "bun:test";

import { AiAgentEventKind, EVENT_CLASS } from "@agent-harness/agent/events/Kinds";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { AiToolCallState } from "@agent-harness/agent/tools/Call";
import { OPERATION_IDS } from "@agent-harness/core/operations/Names";
import { OperationAttemptStatus, OperationRunStatus, operationEventKindOf } from "@agent-harness/core/operations/Run";
import { WireErrorCode } from "@agent-harness/protocol";
import { FeedGap, TraceDropped } from "@agent-harness/protocol/ws/Feed";
import { SessionEventKind } from "@agent-harness/sessions/Events";

import type { AllowEntry } from "./AllowList";
import { RULE, checkJournal, drainAndRead } from "./JournalVerifier";
import type { JournalData, JournalHost, JournalLine, JournalRun, JournalSession } from "./JournalVerifier";
import { defineManifest } from "./Manifest";
import type { GoldenManifest } from "./Manifest";
import { PLUGIN_EVENTS } from "./PluginEvents";

const K = AiAgentEventKind;
const S = SessionEventKind;
const OP_A = OPERATION_IDS[0]!;

const SESSION = "s1";
const TURN = "t1";

// ── builders ────────────────────────────────────────────────────────────────────

const classOf = (kind: string): string => ((Object.values(S) as string[]).includes(kind) ? "session" : EVENT_CLASS[kind as AiAgentEventKind]);
const line = (kind: string, seq: number, extra: Record<string, unknown> = {}): JournalLine => ({ c: classOf(kind), e: { kind, seq, turnId: TURN, ...extra } });
const call = (id: string, state: string) => ({ call: { toolUseId: id, state } });
const modelStep = { step: 1, purpose: "turn", node: null };

/** A clean turn: seq 1..9, one tool call, ended completed, persisted, state changed. */
function cleanLines(): JournalLine[] {
  return [
    line(S.SessionCreated, 1),
    line(K.RequestReceived, 2),
    line(K.TurnStarted, 3),
    line(K.ModelRequested, 4, modelStep),
    line(K.ModelGenerated, 5, modelStep),
    line(K.ToolStarted, 6, call("c1", AiToolCallState.Running)),
    line(K.ToolResult, 7, call("c1", AiToolCallState.Succeeded)),
    line(K.TurnEnded, 8, { state: AiTurnOutcome.Completed }),
    line(S.TurnPersisted, 9, { state: AiTurnOutcome.Completed, inputTokens: 10, outputTokens: 5, errorCode: null, errorMessage: null, cause: null }),
    line(S.SessionStateChanged, 10),
  ];
}

const runOf = (operation: string, status: OperationRunStatus, extra: Partial<JournalRun> = {}): JournalRun => ({
  id: `run_${operation}`,
  operation,
  status,
  skipReason: null,
  turnId: TURN,
  settingsDigest: "sd",
  inputDigest: "id",
  attempts: [{ n: 1, status: OperationAttemptStatus.Ok, errorType: null }],
  ...extra,
});
const runEvent = (run: JournalRun, seq: number): JournalLine => line(operationEventKindOf(run.status), seq, { run: { id: run.id, operation: run.operation, status: run.status } });
const ledgerOf = (run: JournalRun) => run.attempts.map((attempt) => ({ purpose: run.operation, messageId: `${run.id}:${attempt.n}` }));

function journal(lines: readonly JournalLine[] = cleanLines(), extra: Partial<JournalSession> = {}, plugin: readonly string[] = []): JournalData {
  const session: JournalSession = { id: SESSION, turns: [{ id: TURN, lines }], traceProblems: [], runs: [], ledger: [], usageTokens: 100, loadErrors: [], ...extra };
  return { sessions: [session], plugin, strict: false };
}

/** The clean lines with one edit. */
const edited = (change: (lines: JournalLine[]) => JournalLine[]): JournalData => journal(change(cleanLines()));
const without = (kind: string) => (lines: JournalLine[]): JournalLine[] => lines.filter((one) => one.e.kind !== kind);

const manifest = (extra: Partial<GoldenManifest> = {}): GoldenManifest => defineManifest({ id: "G00", tier: "offline", cost: "free", ...extra });
const rules = (data: JournalData, mf = manifest(), allow: AllowEntry[] = []): string[] => checkJournal(data, mf, allow).findings.map((finding) => finding.rule);

// ── the verifier fails what it must ─────────────────────────────────────────────

describe("JournalVerifier passes a clean journal", () => {
  test("no findings", () => {
    expect(checkJournal(journal(), manifest()).findings).toEqual([]);
  });

  test("model.retrying is a warning, not a finding", () => {
    const result = checkJournal(edited((lines) => [...lines.slice(0, 5), line(K.ModelRetrying, 5.5 as number), ...lines.slice(5)]), manifest());
    expect(result.ok).toBe(true);
    expect(result.warnings).toHaveLength(1);
  });
});

describe("JournalVerifier fails a bad journal", () => {
  const droppedMarker: JournalLine = { c: "marker", e: { kind: TraceDropped.shape.kind.value, seq: 4, count: 2 } };
  const gapMarker: JournalLine = { c: "marker", e: { kind: FeedGap.shape.kind.value, after: 3, through: 5 } };
  const failedRun = runOf(OP_A, OperationRunStatus.Failed);
  const okRun = runOf(OP_A, OperationRunStatus.Ok);
  const withRun = (run: JournalRun, ledger = ledgerOf(run), withEvent = true): JournalData =>
    journal(withEvent ? [...cleanLines(), runEvent(run, 11)] : cleanLines(), { runs: [run], ledger });

  const cases: [string, JournalData, string, GoldenManifest?][] = [
    ["a failed turn (turn.ended is not completed)", edited((l) => l.map((one) => (one.e.kind === K.TurnEnded ? line(K.TurnEnded, 8, { state: AiTurnOutcome.Failed }) : one))), RULE.Forbidden],
    ["a turn.persisted that carries an error", edited((l) => l.map((one) => (one.e.kind === S.TurnPersisted ? { ...one, e: { ...one.e, errorCode: "boom" } } : one))), RULE.Forbidden],
    ["a tool.started without its tool.result", edited(without(K.ToolResult)), RULE.Unclosed],
    ["a tool.result that failed", edited((l) => l.map((one) => (one.e.kind === K.ToolResult ? line(K.ToolResult, 7, call("c1", AiToolCallState.Failed)) : one))), RULE.Forbidden],
    ["a duplicate seq", edited((l) => l.map((one) => (one.e.seq === 5 ? { ...one, e: { ...one.e, seq: 4 } } : one))), RULE.SeqOrder],
    ["a seq that goes back", edited((l) => l.map((one) => (one.e.seq === 5 ? { ...one, e: { ...one.e, seq: 1 } } : one))), RULE.SeqOrder],
    ["a model.failed", edited((l) => [...l.slice(0, 5), line(K.ModelFailed, 5.5 as number), ...l.slice(5)]), RULE.Forbidden],
    ["a tool.result before its tool.started", edited((l) => [...l.slice(0, 5), l[6]!, l[5]!, ...l.slice(7)]), RULE.Pair],
    ["a model.generated before its model.requested", edited((l) => [...l.slice(0, 3), l[4]!, l[3]!, ...l.slice(5)]), RULE.Pair],
    ["a turn.resumed with no turn.suspended", edited((l) => [...l.slice(0, 7), line(K.TurnResumed, 7.5 as number), ...l.slice(7)]), RULE.Pair],
    ["a turn without turn.persisted", edited(without(S.TurnPersisted)), RULE.Persisted],
    ["a loop event after turn.persisted", edited((l) => [...l, line(K.ModelRequested, 11, modelStep)]), RULE.Persisted],
    ["session.created on a later turn", journal(cleanLines()), RULE.SessionCreated],
    ["a trace.dropped marker", edited((l) => [...l.slice(0, 4), droppedMarker, ...l.slice(4)]), RULE.MarkerDropped],
    ["a feed.gap marker", edited((l) => [...l.slice(0, 4), gapMarker, ...l.slice(4)]), RULE.MarkerDropped],
    ["a line of an unknown class", edited((l) => [...l, { c: "other", e: { kind: K.ToolResult, seq: 12 } }]), RULE.Shape],
    ["a kind in the wrong class", edited((l) => [...l, { c: "session", e: { kind: K.ToolResult, seq: 12 } }]), RULE.Shape],
    ["a line without seq", edited((l) => [...l, { c: "commit", e: { kind: K.ToolStarted } }]), RULE.Shape],
    ["a required kind that is missing", journal(), RULE.Required, manifest({ events: [{ kind: K.AskRequested, min: 1 }] })],
    ["a required kind with the wrong field", journal(), RULE.Required, manifest({ events: [{ kind: K.TurnEnded, min: 1, where: { field: "state", value: AiTurnOutcome.Failed } }] })],
    ["a required run that is missing", journal(), RULE.Required, manifest({ runs: [{ operation: OP_A, status: OperationRunStatus.Ok, min: 1 }] })],
    ["a kind the manifest forbids", journal(), RULE.Forbidden, manifest({ forbidden: [K.ToolStarted] })],
    ["an unexpected operation.failed", withRun(failedRun), RULE.Forbidden],
    ["a run the manifest does not list", withRun(failedRun), RULE.RunStatus],
    ["a skipped run whose reason the manifest does not list", withRun(runOf(OP_A, OperationRunStatus.Skipped, { skipReason: "not_needed", attempts: [] })), RULE.RunStatus],
    ["a run with an empty settings digest", withRun({ ...okRun, settingsDigest: " " }), RULE.RunDigest],
    ["an ok run with no attempt", withRun({ ...okRun, attempts: [] }), RULE.RunAttempt],
    ["a failed attempt", withRun({ ...okRun, attempts: [{ n: 1, status: OperationAttemptStatus.Failed, errorType: null }] }), RULE.RunAttempt],
    ["a stale_calibration attempt", withRun({ ...okRun, attempts: [{ n: 1, status: OperationAttemptStatus.StaleCalibration, errorType: null }] }), RULE.RunAttempt],
    ["an attempt with an errorType", withRun({ ...okRun, attempts: [{ n: 1, status: OperationAttemptStatus.Ok, errorType: "timeout" }] }), RULE.RunAttempt],
    ["an attempt with no ledger row", withRun(okRun, []), RULE.RunLedger],
    ["a stored run with no event", withRun(okRun, ledgerOf(okRun), false), RULE.RunEvent],
    ["an event whose run is not stored", journal([...cleanLines(), runEvent(okRun, 11)]), RULE.RunEvent],
    ["trace problems", journal(cleanLines(), { traceProblems: ["expected one root, found 2"] }), RULE.Trace],
    ["session usage below the persisted tokens", journal(cleanLines(), { usageTokens: 14 }), RULE.Usage],
    ["a missing trace store", journal(cleanLines(), { loadErrors: [{ code: WireErrorCode.TraceNotConfigured, message: "this deployment keeps no session traces" }] }), RULE.TraceNotConfigured],
    ["a failed read", journal(cleanLines(), { loadErrors: [{ code: null, message: "boom" }] }), RULE.Load],
  ];

  const normalized = cases.map(([name, data, rule, mf]): [string, JournalData, string, GoldenManifest] => [name, data, rule, mf ?? manifest()]);
  test.each(normalized)("%s", (_name, data, rule, mf) => {
    const data2 = rule === RULE.SessionCreated ? { ...data, sessions: [{ ...data.sessions[0]!, turns: [data.sessions[0]!.turns[0]!, { id: "t2", lines: data.sessions[0]!.turns[0]!.lines }] }] } : data;
    expect(rules(data2, mf)).toContain(rule);
  });

  test("a required plugin event that never came (mcp/changed)", () => {
    expect(rules(journal(), manifest({ pluginEvents: [{ name: PLUGIN_EVENTS.McpChanged, min: 1 }] }))).toContain(RULE.Required);
  });

  test.each([PLUGIN_EVENTS.SkillsRefused, PLUGIN_EVENTS.McpWarned, PLUGIN_EVENTS.BundlesRefused])("a forbidden plugin event (%s)", (name) => {
    expect(rules(journal(cleanLines(), {}, [name]))).toContain(RULE.Forbidden);
  });
});

// ── the allow-list ──────────────────────────────────────────────────────────────

describe("JournalVerifier allow-list", () => {
  const escalated = runOf(OP_A, OperationRunStatus.Escalated);
  const denied = (id: string) => call(id, AiToolCallState.AwaitingReply);
  const escalation = (): JournalData => {
    const lines = cleanLines();
    const at = 7;
    lines.splice(at, 0, line(K.ToolApprovalRequested, 7.1, denied("c2")), line(K.ToolApprovalDenied, 7.2, denied("c2")));
    return journal([...lines, runEvent(escalated, 20)], { runs: [escalated], ledger: ledgerOf(escalated) });
  };
  const listed = manifest({ runs: [{ operation: OP_A, status: OperationRunStatus.Escalated, min: 1 }] });
  const entries: AllowEntry[] = [
    { kind: K.OperationFailed, session: SESSION, turn: 1, reason: "the permission check escalated on purpose" },
    { kind: K.ToolApprovalDenied, session: SESSION, turn: 1, reason: "the risky call was refused on purpose" },
  ];

  test("an allow-listed escalation (operation.failed and tool.approval_denied) passes", () => {
    expect(checkJournal(escalation(), listed, entries).findings).toEqual([]);
  });

  test("without the entries the same journal fails", () => {
    expect(rules(escalation(), listed)).toContain(RULE.Forbidden);
  });

  test("an entry for another turn does not allow it", () => {
    expect(rules(escalation(), listed, [{ ...entries[0]!, turn: 4 }, entries[1]!])).toContain(RULE.Forbidden);
  });

  test("an entry that matches a field value allows the event", () => {
    const failedTurn = edited((l) => l.map((one) => (one.e.kind === K.TurnEnded ? line(K.TurnEnded, 8, { state: AiTurnOutcome.Canceled }) : one)));
    // turn.ended is forbidden by state only; the entry names the state, so a different state is not allowed.
    const entry = (value: string): AllowEntry => ({ kind: K.TurnEnded, field: "state", value, session: SESSION, reason: "the test cancels the turn" });
    expect(checkJournal(failedTurn, manifest(), [entry(AiTurnOutcome.Canceled)]).findings).toEqual([]);
    expect(rules(failedTurn, manifest(), [entry(AiTurnOutcome.Failed)])).toContain(RULE.Forbidden);
  });

  test("an unused entry is a finding", () => {
    expect(rules(journal(), manifest(), [{ kind: K.ModelFailed, session: SESSION, reason: "never happens" }])).toContain(RULE.AllowUnused);
  });
});

// ── drainAndRead ────────────────────────────────────────────────────────────────

describe("drainAndRead", () => {
  const caller = { id: "ann" } as never;
  const hostWith = (traceLines: JournalLine[]): JournalHost =>
    ({
      listTurns: async () => ({ items: [{ id: TURN }] }),
      streamTurnTrace: async function* () {
        for (const one of traceLines) {
          yield { v: 1, c: one.c, e: one.e };
        }
      },
      buildSessionTrace: async () => ({ problems: [] }),
      listOperationRuns: async () => ({ items: [] }),
      getOperationRun: async () => {
        throw new Error("no runs");
      },
      sessionUsage: async () => ({ tokens: 100 }),
      turnCalls: async () => ({ items: [] }),
    }) as unknown as JournalHost;

  test("returns once every turn is persisted and the reads agree", async () => {
    const data = await drainAndRead({ host: hostWith(cleanLines()), caller, sessionIds: [SESSION], timeoutMs: 2000, intervalMs: 5 });
    expect(data.sessions[0]!.turns[0]!.lines).toHaveLength(10);
  });

  test("a journal that never settles fails with STALE: verifier", async () => {
    const open = cleanLines().filter((one) => one.e.kind !== S.TurnPersisted);
    await expect(drainAndRead({ host: hostWith(open), caller, sessionIds: [SESSION], timeoutMs: 50, intervalMs: 5 })).rejects.toThrow("STALE: verifier");
  });
});


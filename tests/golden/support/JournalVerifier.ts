import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { AiToolCallState } from "@agent-harness/agent/tools/Call";
import type { AiCaller } from "@agent-harness/core/Caller";
import { OperationAttemptStatus, OperationDecidedBy, OperationEventKind, OperationRunStatus, operationEventKindOf } from "@agent-harness/core/operations/Run";
import { FIRST_SENTENCE } from "@agent-harness/core/operations/Title";

import type { IHost } from "@agent-harness/host";
import { WireErrorCode } from "@agent-harness/protocol";
import { FEED_KINDS, FeedGap, FeedLine, TraceDropped } from "@agent-harness/protocol/ws/Feed";
import { MemoryChangedEventSchema, SessionEventKind } from "@agent-harness/sessions/Events";

import { allowList, matchAllow, unusedEntries } from "./AllowList";
import type { AllowEntry, AllowFinding, AllowSlot } from "./AllowList";
import type { ExpectedEvent, GoldenManifest } from "./Manifest";
import { PLUGIN_EVENTS } from "./PluginEvents";
import type { PluginEventCollector } from "./PluginEvents";

/**
 * The journal verifier (plan section 3). The checks are pure functions over `JournalData` (plain data); `readJournal` fills
 * that data from the host's stored records, `verifyJournal` reads, drains and checks.
 */

// ── the data ────────────────────────────────────────────────────────────────────

/** One line of a stored trace: `{ c: class, e: event }`; a marker has `c` marker. */
export type JournalLine = { readonly c: string; readonly e: Readonly<Record<string, unknown>> };
export type JournalTurn = { readonly id: string; readonly lines: readonly JournalLine[] };
export type JournalAttempt = { readonly n: number; readonly status: string; readonly errorType: string | null };
export type JournalRun = {
  readonly id: string;
  readonly operation: string;
  readonly status: OperationRunStatus;
  readonly skipReason: string | null;
  readonly turnId: string | null;
  readonly settingsDigest: string;
  readonly inputDigest: string;
  /** The instant first-sentence title run: written at once, with no model call, no attempt and no digest. */
  readonly provisional?: boolean;
  /** The run is a person's action (a rename, an added fact): no model call, no attempt, no digest and no operation event. */
  readonly person?: boolean;
  readonly attempts: readonly JournalAttempt[];
};
/** A row of the usage ledger: what one model call was for, and the message id it carries. */
export type JournalLedgerRow = { readonly purpose: string; readonly messageId: string };
/** A load that failed: its error code (when it has one) and where. */
export type JournalLoadError = { readonly code: string | null; readonly message: string; readonly turn?: string };
export type JournalSession = {
  readonly id: string;
  readonly turns: readonly JournalTurn[];
  readonly traceProblems: readonly string[];
  readonly runs: readonly JournalRun[];
  readonly ledger: readonly JournalLedgerRow[];
  /** `host.sessionUsage(...).tokens`: input plus output tokens. */
  readonly usageTokens: number;
  readonly loadErrors: readonly JournalLoadError[];
};
export type JournalData = {
  readonly sessions: readonly JournalSession[];
  /** The plugin bus events the collector saved (names only). */
  readonly plugin: readonly string[];
  /** Also parse every line with the protocol schema (stored lines only; crafted ones are not complete). */
  readonly strict: boolean;
};

export type Finding = { readonly session: string; readonly turn: string; readonly seq?: number; readonly rule: string; readonly message: string };
export type VerifyResult = { readonly findings: readonly Finding[]; readonly warnings: readonly Finding[]; readonly ok: boolean };

/** The rule names a finding carries. */
export const RULE = {
  Load: "load",
  TraceNotConfigured: "trace.not_configured",
  Shape: "shape",
  MarkerDropped: "marker.dropped",
  SeqOrder: "order.seq",
  Pair: "order.pair",
  Unclosed: "order.unclosed",
  Persisted: "order.persisted",
  SessionCreated: "order.session_created",
  Required: "required",
  Forbidden: "forbidden",
  RunStatus: "runs.status",
  RunDigest: "runs.digest",
  RunAttempt: "runs.attempt",
  RunLedger: "runs.ledger",
  RunEvent: "runs.event",
  Trace: "trace.problems",
  Usage: "usage",
  AllowUnused: "allow.unused",
  Warning: "warning",
} as const;

const NO_TURN = "-";
const K = AiAgentEventKind;
const S = SessionEventKind;
const MEMORY_CHANGED: string = MemoryChangedEventSchema.unwrap().shape.kind.parse(undefined);
const KIND_DROPPED: string = TraceDropped.shape.kind.value;
const KIND_GAP: string = FeedGap.shape.kind.value;
const MARKER_CLASS = "marker" satisfies keyof typeof FEED_KINDS;
const CLASS_KINDS: Readonly<Record<string, readonly string[]>> = FEED_KINDS;

const kindOf = (line: JournalLine): string => String(line.e.kind);
const seqOf = (line: JournalLine): number | undefined => (typeof line.e.seq === "number" ? line.e.seq : undefined);
const isMarker = (line: JournalLine): boolean => line.c === MARKER_CLASS;

function pathOf(value: unknown, path: string): unknown {
  let at: unknown = value;
  for (const part of path.split(".")) {
    if (at === null || typeof at !== "object") {
      return undefined;
    }
    at = (at as Record<string, unknown>)[part];
  }
  return at;
}

const callOf = (line: JournalLine): Record<string, unknown> => (pathOf(line.e, "call") ?? {}) as Record<string, unknown>;
const callIdOf = (line: JournalLine): string => String(callOf(line).toolUseId ?? "");

// ── a finding with its allow-list reading ───────────────────────────────────────

type Candidate = { readonly finding: Finding; readonly allow?: readonly AllowFinding[] };

type Context = {
  readonly data: JournalData;
  readonly manifest: GoldenManifest;
  readonly slots: readonly AllowSlot[];
  readonly out: Candidate[];
  readonly warnings: Finding[];
};

function add(ctx: Context, finding: Finding, allow?: readonly AllowFinding[]): void {
  ctx.out.push({ finding, allow });
}

function turnNumber(session: JournalSession, turnId: string | null): number | undefined {
  const at = session.turns.findIndex((turn) => turn.id === turnId);
  return at < 0 ? undefined : at + 1;
}

// ── 0. loading problems ─────────────────────────────────────────────────────────

function checkLoad(ctx: Context): void {
  for (const session of ctx.data.sessions) {
    for (const error of session.loadErrors) {
      const rule = error.code === WireErrorCode.TraceNotConfigured ? RULE.TraceNotConfigured : RULE.Load;
      add(ctx, { session: session.id, turn: error.turn ?? NO_TURN, rule, message: `${error.code ?? "error"}: ${error.message}` });
    }
  }
}

// ── 1. shape ────────────────────────────────────────────────────────────────────

function checkShape(ctx: Context, session: JournalSession, turn: JournalTurn): void {
  for (const line of turn.lines) {
    const kind = kindOf(line);
    const seq = seqOf(line);
    const where = { session: session.id, turn: turn.id, seq };
    if (isMarker(line)) {
      if (kind === KIND_DROPPED || kind === KIND_GAP) {
        add(ctx, { ...where, rule: RULE.MarkerDropped, message: `the trace carries a ${kind} marker: lines were lost` });
      }
      continue;
    }
    const kinds = CLASS_KINDS[line.c];
    if (kinds === undefined) {
      add(ctx, { ...where, rule: RULE.Shape, message: `line class "${line.c}" is not one of ${Object.keys(CLASS_KINDS).join(", ")}` });
    } else if (!kinds.includes(kind) && kind !== MEMORY_CHANGED) {
      add(ctx, { ...where, rule: RULE.Shape, message: `kind "${kind}" is not a ${line.c} kind` });
    } else if (seq === undefined && kind !== MEMORY_CHANGED) {
      add(ctx, { ...where, rule: RULE.Shape, message: `${kind} has no numeric seq` });
    } else if (ctx.data.strict) {
      const parsed = FeedLine.safeParse({ v: 1, c: line.c, e: line.e });
      if (!parsed.success) {
        add(ctx, { ...where, rule: RULE.Shape, message: `${kind} does not parse: ${parsed.error.issues[0]?.message ?? "invalid"}` });
      }
    }
  }
}

// ── 2. order, per turn ──────────────────────────────────────────────────────────

/** A pair rule: each `after` line needs an earlier `before` line with the same key. */
type PairRule = {
  readonly before: string;
  readonly after: readonly string[];
  readonly key: (line: JournalLine) => string;
  /** An `after` without a `before` is a finding. */
  readonly requireBefore: boolean;
  /** A `before` without an `after` is a finding. */
  readonly requireAfter: boolean;
  /** An `after` this holds for needs no `before` (an approval the permissions gave at once, `automatic`, was never asked). */
  readonly unasked?: (line: JournalLine) => boolean;
};

const stepKey = (line: JournalLine): string => `${String(line.e.step)}:${String(line.e.purpose)}:${String(line.e.node)}`;

const PAIR_RULES: readonly PairRule[] = [
  { before: K.ToolStarted, after: [K.ToolResult], key: callIdOf, requireBefore: false, requireAfter: true },
  { before: K.ModelRequested, after: [K.ModelGenerated], key: stepKey, requireBefore: true, requireAfter: false },
  { before: K.ToolApprovalRequested, after: [K.ToolApprovalAccepted, K.ToolApprovalDenied], key: callIdOf, requireBefore: true, requireAfter: false, unasked: (line) => line.e.automatic === true },
  { before: K.TurnSuspended, after: [K.TurnResumed], key: () => "", requireBefore: true, requireAfter: false },
];

/** What may come after `turn.persisted`. */
const AFTER_PERSISTED: ReadonlySet<string> = new Set([K.OperationCompleted, K.OperationFailed, K.OperationSkipped, S.SessionStateChanged, MEMORY_CHANGED]);

function checkPairs(ctx: Context, session: JournalSession, turn: JournalTurn, lines: readonly JournalLine[]): void {
  for (const rule of PAIR_RULES) {
    const firstBefore = new Map<string, number>();
    const afters = new Map<string, number>();
    lines.forEach((line, at) => {
      const kind = kindOf(line);
      const key = rule.key(line);
      if (kind === rule.before && !firstBefore.has(key)) {
        firstBefore.set(key, at);
      } else if (rule.after.includes(kind)) {
        afters.set(key, (afters.get(key) ?? 0) + 1);
        const before = firstBefore.get(key);
        if (before === undefined && rule.unasked?.(line) !== true && (rule.requireBefore || lines.some((other) => kindOf(other) === rule.before && rule.key(other) === key))) {
          add(ctx, { session: session.id, turn: turn.id, seq: seqOf(line), rule: RULE.Pair, message: `${kind} (${key || "-"}) comes before its ${rule.before}` });
        }
      }
    });
    if (rule.requireAfter) {
      for (const [key, at] of firstBefore) {
        if (!afters.has(key)) {
          add(ctx, { session: session.id, turn: turn.id, seq: seqOf(lines[at]!), rule: RULE.Unclosed, message: `${rule.before} (${key || "-"}) has no ${rule.after.join(" or ")}` });
        }
      }
    }
  }
}

function checkOrder(ctx: Context, session: JournalSession, turn: JournalTurn, index: number): void {
  const lines = turn.lines.filter((line) => !isMarker(line));
  // `seq` is unique and increasing (a gap is normal: the deltas are not read).
  let last = 0;
  for (const line of lines) {
    const seq = seqOf(line);
    if (seq === undefined) {
      continue;
    }
    if (seq <= last) {
      add(ctx, { session: session.id, turn: turn.id, seq, rule: RULE.SeqOrder, message: `seq ${seq} after ${last}: ${seq === last ? "duplicate" : "not increasing"}` });
    }
    last = Math.max(last, seq);
  }
  checkPairs(ctx, session, turn, lines);
  const ended = lines.findIndex((line) => kindOf(line) === K.TurnEnded);
  const persisted = lines.map(kindOf).indexOf(S.TurnPersisted);
  if (persisted < 0) {
    add(ctx, { session: session.id, turn: turn.id, rule: RULE.Persisted, message: `no ${S.TurnPersisted}` });
  } else {
    if (ended < 0 || ended > persisted) {
      add(ctx, { session: session.id, turn: turn.id, rule: RULE.Persisted, message: `${K.TurnEnded} must come before ${S.TurnPersisted}` });
    }
    for (const line of lines.slice(persisted + 1)) {
      if (!AFTER_PERSISTED.has(kindOf(line))) {
        add(ctx, { session: session.id, turn: turn.id, seq: seqOf(line), rule: RULE.Persisted, message: `${kindOf(line)} after ${S.TurnPersisted}` });
      }
    }
  }
  if (index > 0 && lines.some((line) => kindOf(line) === S.SessionCreated)) {
    add(ctx, { session: session.id, turn: turn.id, rule: RULE.SessionCreated, message: `${S.SessionCreated} only belongs to the first turn` });
  }
}

// ── 3. required kinds ───────────────────────────────────────────────────────────

function matchesEvent(line: JournalLine, expected: ExpectedEvent): boolean {
  return kindOf(line) === expected.kind && (expected.where === undefined || pathOf(line.e, expected.where.field) === expected.where.value);
}

function checkRequired(ctx: Context): void {
  const lines = ctx.data.sessions.flatMap((session) => session.turns.flatMap((turn) => turn.lines));
  for (const expected of ctx.manifest.events) {
    const found = lines.filter((line) => matchesEvent(line, expected)).length;
    if (found < expected.min) {
      const where = expected.where === undefined ? "" : ` where ${expected.where.field} = ${String(expected.where.value)}`;
      add(ctx, { session: "*", turn: NO_TURN, rule: RULE.Required, message: `${expected.kind}${where}: found ${found}, need ${expected.min}` });
    }
  }
  for (const expected of ctx.manifest.pluginEvents) {
    const found = ctx.data.plugin.filter((name) => name === expected.name).length;
    if (found < expected.min) {
      add(ctx, { session: "*", turn: NO_TURN, rule: RULE.Required, message: `plugin event ${expected.name}: found ${found}, need ${expected.min}` });
    }
  }
}

// ── 4. forbidden kinds ──────────────────────────────────────────────────────────

/** Kinds that are findings wherever they appear (the allow-list may name them). */
const FORBIDDEN_KINDS: readonly string[] = [
  K.RequestRefused,
  K.ModelFailed,
  K.HookFailed,
  K.ControlRejected,
  K.ToolApprovalDenied,
  K.PermissionDenied,
  K.OperationFailed,
];

/** Kinds that are warnings, never failures. */
const WARNING_KINDS: readonly string[] = [K.ModelRetrying, K.ModelCacheMissSuspected, K.SkillToolsChecked];

const FORBIDDEN_PLUGIN_EVENTS: readonly string[] = [PLUGIN_EVENTS.McpWarned, PLUGIN_EVENTS.SkillsRefused, PLUGIN_EVENTS.BundlesRefused];
const FAILED_CALL_STATES: readonly string[] = [AiToolCallState.Failed, AiToolCallState.Denied];
const PERSISTED_ERROR_FIELDS = ["errorCode", "errorMessage", "cause"] as const;

/** What an allow-list entry can match on an event: the event itself, and for an operation event its run's operation and status. */
function dataOf(line: JournalLine): Record<string, unknown> {
  return { ...line.e, operation: pathOf(line.e, "run.operation"), status: pathOf(line.e, "run.status") };
}

function checkForbidden(ctx: Context, session: JournalSession, turn: JournalTurn, index: number): void {
  const number = index + 1;
  for (const line of turn.lines) {
    if (isMarker(line)) {
      continue;
    }
    const kind = kindOf(line);
    const where = { session: session.id, turn: turn.id, seq: seqOf(line) };
    const data = dataOf(line);
    const allow = (name: string, extra: Record<string, unknown> = {}): AllowFinding => ({ kind: name, session: session.id, turn: number, data: { ...data, ...extra } });
    const forbid = (message: string, ...alsoAllow: AllowFinding[]): void => add(ctx, { ...where, rule: RULE.Forbidden, message }, [allow(kind), ...alsoAllow]);
    if (WARNING_KINDS.includes(kind)) {
      ctx.warnings.push({ ...where, rule: RULE.Warning, message: `${kind} (tolerated)` });
    }
    if (FORBIDDEN_KINDS.includes(kind) || ctx.manifest.forbidden.some((forbidden) => forbidden === kind)) {
      const operation = pathOf(line.e, "run.operation");
      forbid(`${kind}${typeof operation === "string" ? ` (${operation})` : ""} is forbidden`, ...(typeof operation === "string" ? [allow(operation)] : []));
    } else if (kind === K.ToolResult && FAILED_CALL_STATES.includes(String(callOf(line).state))) {
      forbid(`tool.result ended ${String(callOf(line).state)}`, allow(kind, { state: callOf(line).state }));
    } else if (kind === K.TurnEnded && line.e.state !== AiTurnOutcome.Completed) {
      forbid(`${kind} state is ${String(line.e.state)}, not ${AiTurnOutcome.Completed}`);
    } else if (kind === S.TurnPersisted) {
      for (const field of PERSISTED_ERROR_FIELDS) {
        if (line.e[field] !== null && line.e[field] !== undefined) {
          forbid(`${kind}.${field} is set`);
        }
      }
    }
  }
}

function checkPluginForbidden(ctx: Context): void {
  for (const name of ctx.data.plugin) {
    if (FORBIDDEN_PLUGIN_EVENTS.includes(name)) {
      add(ctx, { session: "plugin", turn: NO_TURN, rule: RULE.Forbidden, message: `plugin event ${name} is forbidden` }, [{ kind: name, session: "plugin" }]);
    }
  }
}

// ── 5. operation runs ───────────────────────────────────────────────────────────

function checkRuns(ctx: Context, session: JournalSession): void {
  const events = new Map<string, string>();
  for (const turn of session.turns) {
    for (const line of turn.lines) {
      const runId = pathOf(line.e, "run.id");
      if (!isMarker(line) && (OPERATION_EVENT_KINDS as readonly string[]).includes(kindOf(line)) && typeof runId === "string") {
        events.set(runId, kindOf(line));
      }
    }
  }
  for (const run of session.runs) {
    const number = turnNumber(session, run.turnId);
    const where = { session: session.id, turn: run.turnId ?? NO_TURN };
    const allow = (extra: Record<string, unknown>): AllowFinding[] => [{ kind: run.operation, session: session.id, turn: number, data: { status: run.status, ...extra } }];
    const listed = ctx.manifest.runs.filter((entry) => entry.operation === run.operation);
    const accepted = listed.some((entry) => entry.status === run.status && (run.skipReason === null || entry.skipReason === run.skipReason));
    if (!accepted) {
      const unlistedFine = listed.length === 0 && run.skipReason === null && (run.status === OperationRunStatus.Ok || run.status === OperationRunStatus.Skipped);
      if (!unlistedFine) {
        add(ctx, { ...where, rule: RULE.RunStatus, message: `${run.operation} run ${run.id} is ${run.status}${run.skipReason === null ? "" : ` (${run.skipReason})`}, the manifest does not list it` }, allow({}));
      }
    }
    for (const digest of ["settingsDigest", "inputDigest"] as const) {
      if (run.provisional !== true && run.person !== true && run[digest].trim() === "") {
        add(ctx, { ...where, rule: RULE.RunDigest, message: `${run.operation} run ${run.id}: ${digest} is empty` });
      }
    }
    if (run.provisional !== true && run.person !== true && run.status === OperationRunStatus.Ok && run.attempts.length === 0) {
      add(ctx, { ...where, rule: RULE.RunAttempt, message: `${run.operation} run ${run.id} is ok and has no attempt` });
    }
    for (const attempt of run.attempts) {
      const bad = attempt.status === OperationAttemptStatus.Failed || attempt.status === OperationAttemptStatus.StaleCalibration || attempt.errorType !== null;
      if (bad) {
        add(ctx, { ...where, rule: RULE.RunAttempt, message: `${run.operation} run ${run.id} attempt ${attempt.n}: ${attempt.status}${attempt.errorType === null ? "" : ` (${attempt.errorType})`}` }, allow({ status: attempt.status, errorType: attempt.errorType, attempt: attempt.n }));
      }
      if (run.turnId !== null && !session.ledger.some((row) => row.purpose === run.operation && row.messageId === `${run.id}:${attempt.n}`)) {
        add(ctx, { ...where, rule: RULE.RunLedger, message: `${run.operation} attempt ${run.id}:${attempt.n} has no usage ledger row` });
      }
    }
    const event = events.get(run.id);
    if (run.person === true) {
      continue;
    }
    if (event === undefined) {
      add(ctx, { ...where, rule: RULE.RunEvent, message: `${run.operation} run ${run.id} has no operation event` });
    } else if (event !== operationEventKindOf(run.status)) {
      add(ctx, { ...where, rule: RULE.RunEvent, message: `${run.operation} run ${run.id} is ${run.status} but its event is ${event}` });
    }
  }
  const stored = new Set(session.runs.map((run) => run.id));
  for (const [runId, kind] of events) {
    if (!stored.has(runId)) {
      add(ctx, { session: session.id, turn: NO_TURN, rule: RULE.RunEvent, message: `${kind} names run ${runId}, which is not stored` });
    }
  }
}

/** The allow-list kind of a problem of the stored trace. */
export const TRACE_PROBLEM = "trace.problem";

const OPERATION_EVENT_KINDS: readonly string[] = Object.values(OperationEventKind);

function checkRunCounts(ctx: Context): void {
  const runs = ctx.data.sessions.flatMap((session) => session.runs);
  for (const expected of ctx.manifest.runs) {
    const found = runs.filter((run) => run.operation === expected.operation && run.status === expected.status && (expected.skipReason === undefined || run.skipReason === expected.skipReason)).length;
    if (found < expected.min) {
      add(ctx, { session: "*", turn: NO_TURN, rule: RULE.Required, message: `run ${expected.operation} ${expected.status}: found ${found}, need ${expected.min}` });
    }
  }
}

// ── 6. trace, 7. usage ──────────────────────────────────────────────────────────

function checkTraceAndUsage(ctx: Context, session: JournalSession): void {
  for (const problem of session.traceProblems) {
    // an entry can name the one kind of problem it expects: a denied call is in the trace, and in no turn's count of dispatched calls
    const kind = /tool calls but the trace has/.test(problem) ? "tool_call_count" : /model calls but the trace has/.test(problem) ? "model_call_count" : "other";
    add(ctx, { session: session.id, turn: NO_TURN, rule: RULE.Trace, message: problem }, [{ kind: TRACE_PROBLEM, session: session.id, data: { problem: kind } }]);
  }
  let persisted = 0;
  for (const turn of session.turns) {
    for (const line of turn.lines) {
      if (!isMarker(line) && kindOf(line) === S.TurnPersisted) {
        persisted += Number(line.e.inputTokens ?? 0) + Number(line.e.outputTokens ?? 0);
      }
    }
  }
  if (session.usageTokens < persisted) {
    add(ctx, { session: session.id, turn: NO_TURN, rule: RULE.Usage, message: `session usage ${session.usageTokens} is below the ${persisted} tokens its turns persisted` });
  }
}

// ── the whole check ─────────────────────────────────────────────────────────────

/** Run every check over plain data: no host, no I/O. The allow-list entries are consumed here; an unused one is a finding. */
export function checkJournal(data: JournalData, manifest: GoldenManifest, allow: readonly AllowEntry[] = []): VerifyResult {
  const slots = allowList(allow);
  const ctx: Context = { data, manifest, slots, out: [], warnings: [] };
  checkLoad(ctx);
  for (const session of data.sessions) {
    session.turns.forEach((turn, index) => {
      checkShape(ctx, session, turn);
      checkOrder(ctx, session, turn, index);
      checkForbidden(ctx, session, turn, index);
    });
    checkRuns(ctx, session);
    checkTraceAndUsage(ctx, session);
  }
  checkRequired(ctx);
  checkRunCounts(ctx);
  checkPluginForbidden(ctx);

  const findings: Finding[] = [];
  for (const candidate of ctx.out) {
    // Every reading is tried, so each entry that matches is consumed.
    const allowed = (candidate.allow ?? []).map((reading) => matchAllow(slots, reading)).some(Boolean);
    if (!allowed) {
      findings.push(candidate.finding);
    }
  }
  for (const entry of unusedEntries(slots)) {
    findings.push({ session: entry.session, turn: entry.turn === undefined ? NO_TURN : String(entry.turn), rule: RULE.AllowUnused, message: `allow-list entry ${entry.kind} was not used (${entry.reason})` });
  }
  return { findings, warnings: ctx.warnings, ok: findings.length === 0 };
}

// ── loading ─────────────────────────────────────────────────────────────────────

export type JournalHost = Pick<IHost, "listTurns" | "streamTurnTrace" | "buildSessionTrace" | "listOperationRuns" | "getOperationRun" | "sessionUsage" | "turnCalls">;
export type ReadOptions = { readonly host: JournalHost; readonly caller: AiCaller; readonly sessionIds: readonly string[]; readonly plugin?: PluginEventCollector };

function errorOf(error: unknown, turn?: string): JournalLoadError {
  const code = (error as { code?: unknown } | null)?.code;
  return { code: typeof code === "string" ? code : null, message: error instanceof Error ? error.message : String(error), turn };
}

async function readSession(options: ReadOptions, sessionId: string): Promise<JournalSession> {
  const { host, caller } = options;
  const loadErrors: JournalLoadError[] = [];
  const turns: JournalTurn[] = [];
  const ledger: JournalLedgerRow[] = [];
  const runs: JournalRun[] = [];
  let traceProblems: readonly string[] = [];
  let usageTokens = 0;
  try {
    const listed = await host.listTurns({ caller, sessionId });
    for (const turn of listed.items) {
      const lines: JournalLine[] = [];
      try {
        for await (const line of host.streamTurnTrace({ caller, sessionId, turnId: turn.id, includeDeltas: false })) {
          lines.push({ c: String(line.c), e: line.e });
        }
      } catch (error) {
        loadErrors.push(errorOf(error, turn.id));
      }
      turns.push({ id: turn.id, lines });
      try {
        for (const call of (await host.turnCalls({ caller, sessionId, turnId: turn.id })).items) {
          ledger.push({ purpose: call.usage.purpose, messageId: call.usage.messageId });
        }
      } catch (error) {
        loadErrors.push(errorOf(error, turn.id));
      }
    }
  } catch (error) {
    loadErrors.push(errorOf(error));
  }
  try {
    traceProblems = (await host.buildSessionTrace({ caller, sessionId })).problems;
  } catch (error) {
    loadErrors.push(errorOf(error));
  }
  try {
    const listed = await host.listOperationRuns({ caller, sessionId });
    for (const item of listed.items) {
      const run = await host.getOperationRun({ caller, sessionId, runId: item.id });
      runs.push({
        id: run.id,
        operation: run.operation,
        status: run.status,
        skipReason: run.skipReason,
        turnId: run.turnId,
        settingsDigest: run.settingsDigest,
        inputDigest: run.inputDigest,
        person: run.decidedBy === OperationDecidedBy.Person,
        provisional: (run.result as { address?: unknown } | null)?.address === FIRST_SENTENCE,
        attempts: run.attempts.map((attempt) => ({ n: attempt.n, status: attempt.status, errorType: attempt.errorType })),
      });
    }
  } catch (error) {
    loadErrors.push(errorOf(error));
  }
  try {
    usageTokens = (await host.sessionUsage({ caller, sessionId })).tokens;
  } catch (error) {
    loadErrors.push(errorOf(error));
  }
  return { id: sessionId, turns, traceProblems, runs, ledger, usageTokens, loadErrors };
}

/** Read everything the checks need from the host, once. A failed read is kept in the data and becomes a finding. */
export async function readJournal(options: ReadOptions): Promise<JournalData> {
  const sessions: JournalSession[] = [];
  for (const sessionId of options.sessionIds) {
    sessions.push(await readSession(options, sessionId));
  }
  return { sessions, plugin: options.plugin?.events.map((event) => event.name) ?? [], strict: true };
}

const persistedOf = (turn: JournalTurn): boolean => turn.lines.some((line) => !isMarker(line) && kindOf(line) === S.TurnPersisted);

/** The stored runs with no operation event on a turn of the session, and the event runs not stored (a person's run has no event). */
function unpairedRuns(session: JournalSession): string[] {
  const eventRuns = new Set<string>();
  for (const turn of session.turns) {
    for (const line of turn.lines) {
      const runId = pathOf(line.e, "run.id");
      if (!isMarker(line) && OPERATION_EVENT_KINDS.includes(kindOf(line)) && typeof runId === "string") {
        eventRuns.add(runId);
      }
    }
  }
  const modelRuns = session.runs.filter((run) => run.person !== true);
  return [
    ...modelRuns.filter((run) => !eventRuns.has(run.id)).map((run) => `run ${run.id} (${run.operation}) has no event`),
    ...[...eventRuns].filter((id) => !modelRuns.some((run) => run.id === id)).map((id) => `event of run ${id} has no stored run`),
  ];
}

/** What keeps the journal from being settled, for the message of a stale wait. */
export function unsettledOf(data: JournalData): string[] {
  return data.sessions.flatMap((session) => [
    ...session.turns.filter((turn) => !persistedOf(turn)).map((turn) => `session ${session.id} turn ${turn.id} has no ${S.TurnPersisted}`),
    ...unpairedRuns(session).map((what) => `session ${session.id}: ${what}`),
  ]);
}

/** Whether the journal has stopped moving: every turn persisted, and every run and operation event has its pair. */
export function isSettled(data: JournalData): boolean {
  return unsettledOf(data).length === 0;
}

const signature = (data: JournalData): string =>
  JSON.stringify(data.sessions.map((session) => [session.id, session.turns.map((turn) => turn.lines.length), session.runs.length, session.ledger.length, session.usageTokens]));

export type DrainOptions = { readonly timeoutMs?: number; readonly intervalMs?: number };

/**
 * Read the journal until it is settled and unchanged between two reads (a bounded poll on a condition, never a bare sleep).
 * Past the timeout it throws `STALE: verifier` with what was missing.
 */
export async function drainAndRead(options: ReadOptions & DrainOptions): Promise<JournalData> {
  const { timeoutMs = 30_000, intervalMs = 250 } = options;
  const started = Date.now();
  let previous = "";
  for (;;) {
    const data = await readJournal(options);
    const now = signature(data);
    if (isSettled(data) && now === previous) {
      return data;
    }
    previous = now;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`STALE: verifier: the journal did not settle in ${timeoutMs} ms (a turn without ${S.TurnPersisted}, or a run without its event): ${unsettledOf(await readJournal(options)).join("; ")}`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

export type VerifyOptions = ReadOptions & DrainOptions & {
  readonly manifest: GoldenManifest;
  readonly allow?: readonly AllowEntry[];
  /** Read once, without waiting for the journal to settle. */
  readonly settle?: boolean;
};

/** Drain, read and check: the journal of the sessions against the manifest and the allow-list. */
export async function verifyJournal(options: VerifyOptions): Promise<VerifyResult> {
  const data = options.settle === false ? await readJournal(options) : await drainAndRead(options);
  return checkJournal(data, options.manifest, options.allow ?? []);
}

export function describeFindings(findings: readonly Finding[]): string {
  return findings.map((finding) => `[${finding.rule}] session ${finding.session} turn ${finding.turn}${finding.seq === undefined ? "" : ` seq ${finding.seq}`}: ${finding.message}`).join("\n");
}

/** `verifyJournal`, throwing the findings as one error. Returns the warnings. */
export async function assertJournal(options: VerifyOptions): Promise<readonly Finding[]> {
  const result = await verifyJournal(options);
  if (!result.ok) {
    throw new Error(`journal verification failed (${result.findings.length}):\n${describeFindings(result.findings)}`);
  }
  return result.warnings;
}

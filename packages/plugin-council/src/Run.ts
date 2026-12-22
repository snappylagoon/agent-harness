import type { AiQuestionAsk } from "@agent-harness/core/ask/index";
import { DEFAULT_WRAP_UP_SECONDS } from "./Config";
import type { Member, Preset } from "./Config";

/** The join of one council turn: it fans out to the members, waits for their own sessions, and ends when it hands over to the chair. */
export const RunPhase = {
  FanningOut: "fanning_out",
  Waiting: "waiting",
  HandedOver: "handed_over",
  Failed: "failed",
  Canceled: "canceled",
} as const;
export type RunPhaseValue = (typeof RunPhase)[keyof typeof RunPhase];

/** Where writable members work: the shared workspace, or each in its own git worktree. */
export const JoinIsolation = { Shared: "shared", Worktree: "worktree" } as const;
export type JoinIsolationValue = (typeof JoinIsolation)[keyof typeof JoinIsolation];
export const DEFAULT_ISOLATION: JoinIsolationValue = JoinIsolation.Shared;

export const MemberStatus = {
  Pending: "pending",
  Completed: "completed",
  Failed: "failed",
  TimedOut: "timed_out",
  Canceled: "canceled",
} as const;

export interface Reply {
  readonly text: string;
  readonly costUsd?: number;
  readonly childSessionId?: string;
  readonly model?: string;
  readonly totalTokens?: number;
  readonly elapsedMs?: number;
  readonly endedAt?: string;
  /** Files the member changed in its worktree (paths), for the chair to merge. */
  readonly changedFiles?: readonly string[];
  /** A note for the reader, for example that the member shared the workspace. */
  readonly warning?: string;
}

export type Settled =
  | { readonly status: typeof MemberStatus.Completed; readonly reply: Reply }
  | { readonly status: typeof MemberStatus.Failed; readonly reason: string }
  | { readonly status: typeof MemberStatus.TimedOut | typeof MemberStatus.Canceled };

/** What a member's own session says now: a turn is running, or its latest turn ended. */
export type MemberOutcome = { readonly kind: "working" } | { readonly kind: "settled"; readonly result: Settled };

/** One member of the join: its own session and the status read from that session's turn state. */
export interface JoinMember {
  readonly index: number;
  readonly sessionId?: string;
  readonly status: (typeof MemberStatus)[keyof typeof MemberStatus];
  readonly reply?: Reply;
  readonly reason?: string;
}

export const CouncilQuestionStatus = { Pending: "pending", Answered: "answered", Closed: "closed" } as const;

export type CouncilQuestion = {
  readonly id: string;
  readonly memberIndex: number;
  readonly text: string;
  readonly form?: AiQuestionAsk;
  readonly model?: string | null;
  readonly afterTurnId: string | null;
  readonly askedAt: number;
} & (
  | { readonly status: typeof CouncilQuestionStatus.Pending | typeof CouncilQuestionStatus.Closed }
  | { readonly status: typeof CouncilQuestionStatus.Answered; readonly reply: string }
);

/** The join record (session scope, collection `runs`; the run id is the join id). */
export interface CouncilRun {
  readonly id: string;
  /** The chair turn this join belongs to. */
  readonly turnId: string;
  readonly phase: RunPhaseValue;
  readonly members: readonly JoinMember[];
  readonly minimumReplies: number;
  readonly wrapUpSeconds: number;
  readonly readOnly: boolean;
  readonly isolation: JoinIsolationValue;
  /** Set once, when the wrap-up deadline passed: members were told to write up, not stopped. */
  readonly wrapUpDue?: boolean;
  /** Roster snapshot taken at turn start. */
  readonly preset: Preset;
  readonly chair?: Member;
  readonly focus: string;
  readonly brief: { readonly context: string; readonly origin?: { readonly timelineId: string; readonly turnId: string | null } };
  readonly contextSource?: "explicit";
  readonly startedAt?: number;
  readonly questions?: readonly CouncilQuestion[];
  /** Legacy field of old stored runs ('background', 'conversation' or absent): read only, never written. */
  readonly mode?: string;
  /** Legacy field of old completed runs: the chair answer the run used to store. Read only, never written. */
  readonly answer?: Reply;
  /** Legacy field of old stored runs: when the chair started. Read only, never written. */
  readonly synthesisStartedAt?: number;
}

export const RunEventKind = {
  MembersCreated: "members_created",
  MemberObserved: "member_observed",
  TurnCanceled: "turn_canceled",
  WrapUpDue: "wrap_up_due",
} as const;

/** Every event names the chair turn it is about; an event of another turn is stale and ignored. */
export type RunEvent =
  | { readonly kind: typeof RunEventKind.MembersCreated; readonly turnId: string; readonly sessionIds: readonly (string | undefined)[] }
  | { readonly kind: typeof RunEventKind.MemberObserved; readonly turnId: string; readonly index: number; readonly outcome: MemberOutcome }
  | { readonly kind: typeof RunEventKind.TurnCanceled; readonly turnId: string }
  | { readonly kind: typeof RunEventKind.WrapUpDue; readonly turnId: string };

const pending = (member: JoinMember): JoinMember => ({ index: member.index, ...(member.sessionId === undefined ? {} : { sessionId: member.sessionId }), status: MemberStatus.Pending });

function settle(member: JoinMember, result: Settled): JoinMember {
  const base = { index: member.index, ...(member.sessionId === undefined ? {} : { sessionId: member.sessionId }) };
  switch (result.status) {
    case MemberStatus.Completed: return { ...base, status: result.status, reply: result.reply };
    case MemberStatus.Failed: return { ...base, status: result.status, reason: result.reason };
    default: return { ...base, status: result.status };
  }
}

const withMember = (join: CouncilRun, index: number, change: (member: JoinMember) => JoinMember): CouncilRun =>
  ({ ...join, members: join.members.map((member) => member.index === index ? change(member) : member) });

/** Waiting ends when no member is working: quorum hands over, a miss fails (replies kept). */
function evaluate(join: CouncilRun): CouncilRun {
  if (join.members.some((member) => member.status === MemberStatus.Pending)) return { ...join, phase: RunPhase.Waiting };
  const replies = join.members.filter((member) => member.status === MemberStatus.Completed).length;
  return { ...join, phase: replies >= join.minimumReplies ? RunPhase.HandedOver : RunPhase.Failed };
}

const reopenable = (status: JoinMember["status"]): boolean =>
  status === MemberStatus.Failed || status === MemberStatus.TimedOut || status === MemberStatus.Completed || status === MemberStatus.Canceled;

function observe(join: CouncilRun, index: number, outcome: MemberOutcome): CouncilRun {
  const member = join.members.find((one) => one.index === index);
  if (member === undefined) return join;
  if (outcome.kind === "working") {
    // A member whose own session runs a new turn (regenerate, retry) is working again, and the join waits for it.
    if (member.status === MemberStatus.Pending) return join;
    if (join.phase === RunPhase.Failed) {
      return member.status === MemberStatus.Failed || member.status === MemberStatus.TimedOut
        ? { ...withMember(join, index, pending), phase: RunPhase.Waiting }
        : join;
    }
    if (join.phase === RunPhase.Waiting) return reopenable(member.status) ? withMember(join, index, pending) : join;
    return join;
  }
  if (member.status !== MemberStatus.Pending) return join;
  if (join.phase === RunPhase.FanningOut) return withMember(join, index, (one) => settle(one, outcome.result));
  if (join.phase !== RunPhase.Waiting) return join;
  return evaluate(withMember(join, index, (one) => settle(one, outcome.result)));
}

/** The one pure reducer of a join. A stale event (another turnId) and an event the phase does not take return the same object. */
export function stepJoin(join: CouncilRun, event: RunEvent): CouncilRun {
  if (event.turnId !== join.turnId) return join;
  switch (event.kind) {
    case RunEventKind.MembersCreated:
      return join.phase === RunPhase.FanningOut
        ? evaluate({ ...join, members: join.members.map((member) => event.sessionIds[member.index] === undefined ? member : { ...member, sessionId: event.sessionIds[member.index]! }) })
        : join;
    case RunEventKind.MemberObserved:
      return observe(join, event.index, event.outcome);
    case RunEventKind.TurnCanceled:
      return join.phase === RunPhase.FanningOut || join.phase === RunPhase.Waiting
        ? { ...join, phase: RunPhase.Canceled, members: join.members.map((member) => member.status === MemberStatus.Pending ? settle(member, { status: MemberStatus.Canceled }) : member) }
        : join;
    case RunEventKind.WrapUpDue:
      return join.phase === RunPhase.Waiting && join.wrapUpDue !== true ? { ...join, wrapUpDue: true } : join;
    default: {
      const unreachable: never = event;
      return unreachable;
    }
  }
}

type OldMemberState = { readonly status?: string; readonly reply?: Reply; readonly reason?: string };
type OldStored = {
  readonly id: string;
  readonly preset: Preset;
  readonly chair?: Member;
  readonly mode?: string;
  readonly focus: string;
  readonly brief: CouncilRun["brief"];
  readonly contextSource?: "explicit";
  readonly startedAt?: number;
  readonly synthesisStartedAt?: number;
  readonly memberSessions?: Readonly<Record<string, string>>;
  readonly questions?: readonly CouncilQuestion[];
  readonly state: { readonly phase: string; readonly members?: readonly OldMemberState[]; readonly answer?: Reply };
};

const OLD_PHASE: Readonly<Record<string, RunPhaseValue>> = {
  queued: RunPhase.FanningOut,
  deliberating: RunPhase.Waiting,
  synthesizing: RunPhase.HandedOver,
  completed: RunPhase.HandedOver,
  failed: RunPhase.Failed,
  canceled: RunPhase.Canceled,
};

const isJoin = (stored: unknown): stored is CouncilRun =>
  typeof stored === "object" && stored !== null && "turnId" in stored && "phase" in stored && Array.isArray((stored as { members?: unknown }).members);

/** Read a stored run record: a join record as it is, an old run record (a `state` with the old phases) normalised to a join. Read only: nothing is rewritten. */
export function readJoin(stored: unknown): CouncilRun {
  if (isJoin(stored)) return stored;
  const old = stored as OldStored;
  const phase = OLD_PHASE[old.state.phase] ?? RunPhase.Failed;
  // A run that ended before it started its members stored none: show them pending.
  const recorded: readonly OldMemberState[] = old.state.members ?? [];
  const oldMembers: readonly OldMemberState[] = old.preset.members.map((_, index) => recorded[index] ?? { status: MemberStatus.Pending });
  const members: JoinMember[] = oldMembers.map((member, index) => {
    const sessionId = old.memberSessions?.[String(index)];
    return {
      index,
      ...(sessionId === undefined ? {} : { sessionId }),
      status: (member.status ?? MemberStatus.Pending) as JoinMember["status"],
      ...(member.reply === undefined ? {} : { reply: member.reply }),
      ...(member.reason === undefined ? {} : { reason: member.reason }),
    };
  });
  return {
    id: old.id,
    turnId: old.brief?.origin?.turnId ?? "",
    phase,
    members,
    minimumReplies: old.preset.minimumReplies,
    wrapUpSeconds: old.preset.wrapUpSeconds ?? DEFAULT_WRAP_UP_SECONDS,
    readOnly: old.preset.readOnly ?? false,
    isolation: DEFAULT_ISOLATION,
    preset: old.preset,
    ...(old.chair === undefined ? {} : { chair: old.chair }),
    focus: old.focus,
    brief: old.brief,
    ...(old.contextSource === undefined ? {} : { contextSource: old.contextSource }),
    ...(old.startedAt === undefined ? {} : { startedAt: old.startedAt }),
    ...(old.questions === undefined ? {} : { questions: old.questions }),
    ...(old.mode === undefined ? {} : { mode: old.mode }),
    ...(old.state.answer === undefined ? {} : { answer: old.state.answer }),
    ...(old.synthesisStartedAt === undefined ? {} : { synthesisStartedAt: old.synthesisStartedAt }),
  };
}

const LEGACY_BACKGROUND_MODE = "background";

/** A run stored by the removed background mode: it only renders, nothing can stop, retry or answer it. */
export function isLegacyBackgroundRun(run: Pick<CouncilRun, "mode">): boolean {
  return run.mode === LEGACY_BACKGROUND_MODE;
}

import type { AiQuestionAsk } from "@agent-harness/core/ask/index";
import type { Member, Preset } from "./Config";

export const RunPhase = {
  Queued: "queued",
  Deliberating: "deliberating",
  Synthesizing: "synthesizing",
  Completed: "completed",
  Failed: "failed",
  Canceled: "canceled",
} as const;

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

export type MemberState = { readonly status: typeof MemberStatus.Pending } | Settled;

export type RunState =
  | { readonly phase: typeof RunPhase.Queued }
  | { readonly phase: typeof RunPhase.Deliberating; readonly members: readonly MemberState[] }
  | { readonly phase: typeof RunPhase.Synthesizing; readonly members: readonly Settled[]; readonly attempt: number }
  | { readonly phase: typeof RunPhase.Completed; readonly members: readonly Settled[]; readonly answer: Reply }
  | { readonly phase: typeof RunPhase.Failed; readonly members: readonly Settled[]; readonly failure: { readonly kind: "chair"; readonly attempt: number } | { readonly kind: "quorum" | "worker_lost" } }
  | { readonly phase: typeof RunPhase.Canceled; readonly members: readonly Settled[] };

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

export interface CouncilRun {
  readonly id: string;
  readonly preset: Preset;
  readonly chair?: Member;
  /** Legacy field of stored runs ('background', 'conversation' or absent): read only, never written. */
  readonly mode?: string;
  readonly focus: string;
  readonly brief: { readonly context: string; readonly origin?: { readonly timelineId: string; readonly turnId: string | null } };
  readonly contextSource?: "explicit";
  readonly startedAt?: number;
  readonly synthesisStartedAt?: number;
  readonly memberSessions?: Readonly<Record<number, string>>;
  readonly questions?: readonly CouncilQuestion[];
  readonly state: RunState;
}

export const RunEventKind = {
  Started: "started",
  MemberSettled: "member_settled",
  MemberReopened: "member_reopened",
  ChairCompleted: "chair_completed",
  ChairFailed: "chair_failed",
  Canceled: "canceled",
  WorkerLost: "worker_lost",
} as const;

export type RunEvent =
  | { readonly kind: typeof RunEventKind.Started; readonly count: number }
  | { readonly kind: typeof RunEventKind.MemberSettled; readonly index: number; readonly result: Settled }
  | { readonly kind: typeof RunEventKind.MemberReopened; readonly index: number }
  | { readonly kind: typeof RunEventKind.Canceled | typeof RunEventKind.WorkerLost }
  | { readonly kind: typeof RunEventKind.ChairCompleted; readonly attempt: number; readonly answer: Reply }
  | { readonly kind: typeof RunEventKind.ChairFailed; readonly attempt: number };

type PendingReplacement = Extract<Settled, { readonly status: typeof MemberStatus.TimedOut | typeof MemberStatus.Canceled }>;

function closeMembers(members: readonly MemberState[], replacement: PendingReplacement): Settled[] {
  return members.map((member) => member.status === MemberStatus.Pending ? replacement : member);
}

function ready(members: readonly Settled[], minimumReplies: number): RunState {
  const replies = members.filter((member) => member.status === MemberStatus.Completed).length;
  return replies >= minimumReplies
    ? { phase: RunPhase.Synthesizing, members, attempt: 1 }
    : { phase: RunPhase.Failed, members, failure: { kind: "quorum" } };
}

export function stepRun(state: RunState, event: RunEvent, minimumReplies: number): RunState {
  switch (event.kind) {
    case RunEventKind.Started:
      return state.phase === RunPhase.Queued
        ? { phase: RunPhase.Deliberating, members: Array.from({ length: event.count }, () => ({ status: MemberStatus.Pending })) }
        : state;
    case RunEventKind.MemberSettled: {
      if (state.phase !== RunPhase.Deliberating || state.members[event.index]?.status !== MemberStatus.Pending) return state;
      const members = state.members.map((member, index) => index === event.index ? event.result : member);
      return members.every((member) => member.status !== MemberStatus.Pending)
        ? ready(members, minimumReplies)
        : { ...state, members };
    }
    case RunEventKind.MemberReopened: {
      // A member that failed or timed out runs again (its own session got a new turn): it is working again, and the run waits for it.
      const reopened = (members: readonly MemberState[]): MemberState[] => members.map((member, index) => index === event.index ? { status: MemberStatus.Pending } : member);
      if (state.phase === RunPhase.Deliberating) {
        const was = state.members[event.index]?.status;
        return was === MemberStatus.Failed || was === MemberStatus.TimedOut ? { ...state, members: reopened(state.members) } : state;
      }
      if (state.phase === RunPhase.Failed && state.failure.kind === "quorum") {
        const was = state.members[event.index]?.status;
        return was === MemberStatus.Failed || was === MemberStatus.TimedOut ? { phase: RunPhase.Deliberating, members: reopened(state.members) } : state;
      }
      return state;
    }
    case RunEventKind.ChairCompleted:
      return state.phase === RunPhase.Synthesizing && state.attempt === event.attempt
        ? { phase: RunPhase.Completed, members: state.members, answer: event.answer }
        : state;
    case RunEventKind.ChairFailed:
      return state.phase === RunPhase.Synthesizing && state.attempt === event.attempt
        ? { phase: RunPhase.Failed, members: state.members, failure: { kind: "chair", attempt: state.attempt } }
        : state;
    case RunEventKind.Canceled:
    case RunEventKind.WorkerLost: {
      if (state.phase !== RunPhase.Queued && state.phase !== RunPhase.Deliberating && state.phase !== RunPhase.Synthesizing) return state;
      const members = state.phase === RunPhase.Queued ? [] : closeMembers(state.members, { status: MemberStatus.Canceled });
      return event.kind === RunEventKind.Canceled
        ? { phase: RunPhase.Canceled, members }
        : { phase: RunPhase.Failed, members, failure: { kind: "worker_lost" } };
    }
    default: {
      const unreachable: never = event;
      return unreachable;
    }
  }
}

const LEGACY_BACKGROUND_MODE = "background";

/** A run stored by the removed background mode: it only renders, nothing can stop, retry or answer it. */
export function isLegacyBackgroundRun(run: Pick<CouncilRun, "mode">): boolean {
  return run.mode === LEGACY_BACKGROUND_MODE;
}

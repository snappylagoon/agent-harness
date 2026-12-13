import { assertNever } from "@agent-harness/client-sdk";

import { LoadState } from "../../client/LoadState";

// What the chat screen is doing, as one value: it replaces a `busy` flag that folded four causes into one (and a transcript that was never
// checked for an error). `modeOf` says what the thread shows (loading, failed, or the turns) and what is going on; the turn actions are off
// while the mode is `Archived` or `Mutating` (`actionsOff`), and `Mutating` names which call it is, so a Retry is not disabled by "something".

export const Mutation = { Send: "send", Regenerate: "regenerate", Answer: "answer", Cancel: "cancel", Branch: "branch" } as const;
export type Mutation = (typeof Mutation)[keyof typeof Mutation];

export const ChatMode = {
  /** The first read of the transcript is in flight (or a retry of a failed one), and there is nothing to show. */
  Loading: "loading",
  /** The transcript could not be read and there is nothing to show; the thread says so and offers Retry. */
  Failed: "failed",
  /** Read-only: the session is archived. */
  Archived: "archived",
  /** One of the screen's calls is in flight. */
  Mutating: "mutating",
  /** A turn is running. */
  Running: "running",
  Idle: "idle",
} as const;
export type ChatMode = (typeof ChatMode)[keyof typeof ChatMode];

export type ChatFacts = {
  readonly transcript: LoadState;
  /** The thread has turns to show (stored or live), so a failed or reloading read does not blank it. */
  readonly hasTurns: boolean;
  readonly archived: boolean;
  readonly running: boolean;
  /** The call in flight, first of the order of `Mutation`; null when none. */
  readonly mutation: Mutation | null;
};

/** The first of the screen's calls that is in flight, in the order of `Mutation`. */
export function mutationOf(pending: Readonly<Record<Mutation, boolean>>): Mutation | null {
  return Object.values(Mutation).find((mutation) => pending[mutation]) ?? null;
}

export function modeOf(facts: ChatFacts): ChatMode {
  if (!facts.hasTurns) {
    switch (facts.transcript) {
      case LoadState.Loading:
        return ChatMode.Loading;
      case LoadState.Failed:
        return ChatMode.Failed;
      case LoadState.Empty:
      case LoadState.Ready:
      case LoadState.Refreshing:
        break;
      default:
        return assertNever(facts.transcript, "load state");
    }
  }
  if (facts.archived) {
    return ChatMode.Archived;
  }
  if (facts.mutation !== null) {
    return ChatMode.Mutating;
  }
  return facts.running ? ChatMode.Running : ChatMode.Idle;
}

/** The turn actions (Retry, Regenerate, Branch, Edit) are off while the session is read-only or a call is in flight. */
export function actionsOff(mode: ChatMode): boolean {
  switch (mode) {
    case ChatMode.Archived:
    case ChatMode.Mutating:
      return true;
    case ChatMode.Loading:
    case ChatMode.Failed:
    case ChatMode.Running:
    case ChatMode.Idle:
      return false;
    default:
      return assertNever(mode, "chat mode");
  }
}

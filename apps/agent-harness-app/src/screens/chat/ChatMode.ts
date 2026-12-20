import { assertNever } from "@agent-harness/client-sdk";

import { LoadState } from "../../client/LoadState";


export const Mutation = { Send: "send", Regenerate: "regenerate", Answer: "answer", Cancel: "cancel", Branch: "branch" } as const;
export type Mutation = (typeof Mutation)[keyof typeof Mutation];

export const ChatMode = {
  Loading: "loading",
  Failed: "failed",
  Archived: "archived",
  Mutating: "mutating",
  Running: "running",
  Idle: "idle",
} as const;
export type ChatMode = (typeof ChatMode)[keyof typeof ChatMode];

export type ChatFacts = {
  readonly transcript: LoadState;
  readonly hasTurns: boolean;
  readonly archived: boolean;
  readonly running: boolean;
  readonly mutation: Mutation | null;
};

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

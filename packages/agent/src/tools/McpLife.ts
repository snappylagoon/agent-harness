/**
 * The lifetime of an `McpRuntime`'s session as one state and one transition function.
 *
 *     Closed(refs) --started--> Opening(attempt, refs) --succeeded--> Open(session, refs)
 *     Opening --failed--> Closed(refs)        Open --lost--> Closed(refs)
 *     Open(session, 1 or 0) --release--> Closed(0), the session to close
 *
 * `refs` is the number of `open()` calls still to be matched by an `aclose()`: it lives in the state, so it cannot drift
 * from the session it counts, and no transition takes it below zero. The runtime does the effects (`close` the session
 * the transition names); the transition itself is pure.
 */

import { assertNever } from "@agent-harness/core";

import type { IAiMcpSession } from "./Transports";

export const McpLifeKind = {
  Closed: "closed",
  Opening: "opening",
  Open: "open",
} as const;
export type McpLifeKind = (typeof McpLifeKind)[keyof typeof McpLifeKind];

export type McpLife =
  | { readonly kind: typeof McpLifeKind.Closed; readonly refs: number }
  | { readonly kind: typeof McpLifeKind.Opening; readonly refs: number; readonly attempt: Promise<IAiMcpSession> }
  | { readonly kind: typeof McpLifeKind.Open; readonly refs: number; readonly session: IAiMcpSession };

export const McpLifeEventKind = {
  Retain: "retain",
  Unretain: "unretain",
  Started: "started",
  Succeeded: "succeeded",
  Failed: "failed",
  Lost: "lost",
  Release: "release",
} as const;
export type McpLifeEventKind = (typeof McpLifeEventKind)[keyof typeof McpLifeEventKind];

export type McpLifeEvent =
  /** `open()` was called. */
  | { readonly kind: typeof McpLifeEventKind.Retain }
  /** An `open()` failed: it holds nothing. */
  | { readonly kind: typeof McpLifeEventKind.Unretain }
  | { readonly kind: typeof McpLifeEventKind.Started; readonly attempt: Promise<IAiMcpSession> }
  | { readonly kind: typeof McpLifeEventKind.Succeeded; readonly attempt: Promise<IAiMcpSession>; readonly session: IAiMcpSession }
  | { readonly kind: typeof McpLifeEventKind.Failed; readonly attempt: Promise<IAiMcpSession> }
  /** The session died (a lost connection, a failed listing): the next call opens a new one. */
  | { readonly kind: typeof McpLifeEventKind.Lost }
  /** `aclose()` was called (and, if an open was in flight, has waited for it). */
  | { readonly kind: typeof McpLifeEventKind.Release };

export type McpLifeStep = {
  readonly life: McpLife;
  /** The session the caller must close, if the transition gave one up. */
  readonly close: IAiMcpSession | null;
};

export const MCP_CLOSED: McpLife = { kind: McpLifeKind.Closed, refs: 0 };

function stay(life: McpLife): McpLifeStep {
  return { life, close: null };
}

export function mcpLifeNext(life: McpLife, event: McpLifeEvent): McpLifeStep {
  switch (event.kind) {
    case McpLifeEventKind.Retain:
      return stay({ ...life, refs: life.refs + 1 });
    case McpLifeEventKind.Unretain:
      return stay({ ...life, refs: Math.max(0, life.refs - 1) });
    case McpLifeEventKind.Started:
      return life.kind === McpLifeKind.Closed ? stay({ kind: McpLifeKind.Opening, refs: life.refs, attempt: event.attempt }) : stay(life);
    case McpLifeEventKind.Succeeded:
      if (life.kind === McpLifeKind.Opening && life.attempt === event.attempt) {
        return stay({ kind: McpLifeKind.Open, refs: life.refs, session: event.session });
      }
      // closed or replaced while it was opening: nothing may be left running
      return { life, close: event.session };
    case McpLifeEventKind.Failed:
      return life.kind === McpLifeKind.Opening && life.attempt === event.attempt ? stay({ kind: McpLifeKind.Closed, refs: life.refs }) : stay(life);
    case McpLifeEventKind.Lost:
      return { life: { kind: McpLifeKind.Closed, refs: life.refs }, close: life.kind === McpLifeKind.Open ? life.session : null };
    case McpLifeEventKind.Release:
      switch (life.kind) {
        case McpLifeKind.Closed:
          return stay(MCP_CLOSED);
        case McpLifeKind.Opening:
          // the runtime waits for the open to settle first; if it did not, the count only goes down
          return stay({ ...life, refs: Math.max(0, life.refs - 1) });
        case McpLifeKind.Open:
          return life.refs > 1 ? stay({ ...life, refs: life.refs - 1 }) : { life: MCP_CLOSED, close: life.session };
        default:
          return assertNever(life);
      }
    default:
      return assertNever(event);
  }
}

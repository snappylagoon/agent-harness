import { assertNever } from "@agent-harness/client-sdk";

import type { ModelChoice } from "./Settings";

// The model chosen in the selector while it is being saved: Settled (the session's labels are the truth) or Saving (the choice the button shows,
// the one in flight, and a newer one waiting). Picks that come while a save is in flight do not each send their own request: the newest waits
// and goes when the one in flight ends, so the LAST choice is what the session ends with and an old response can never overwrite a newer pick.

export const PickKind = { Settled: "settled", Saving: "saving" } as const;
export type PickKind = (typeof PickKind)[keyof typeof PickKind];

export type Pick =
  | { readonly kind: typeof PickKind.Settled }
  /** `shown` is what the button says (the newest pick); `inFlight` is being saved; `queued` is a newer one that has not been sent. */
  | { readonly kind: typeof PickKind.Saving; readonly shown: ModelChoice; readonly inFlight: ModelChoice; readonly queued: ModelChoice | null };

export const SETTLED: Pick = { kind: PickKind.Settled };

/** A step: the next state, and the choice to send now (null: nothing to send). */
export type PickStep = { readonly state: Pick; readonly send: ModelChoice | null };

/** The person picked `choice`. */
export function picked(state: Pick, choice: ModelChoice): PickStep {
  switch (state.kind) {
    case PickKind.Settled:
      return { state: { kind: PickKind.Saving, shown: choice, inFlight: choice, queued: null }, send: choice };
    case PickKind.Saving:
      return { state: { kind: PickKind.Saving, shown: choice, inFlight: state.inFlight, queued: choice }, send: null };
    default:
      return assertNever(state, "model pick");
  }
}

/** The save in flight ended (it worked or it failed): send the waiting pick, or settle (the labels then say what stands). */
export function finished(state: Pick): PickStep {
  switch (state.kind) {
    case PickKind.Settled:
      return { state, send: null };
    case PickKind.Saving:
      return state.queued === null ? { state: SETTLED, send: null } : { state: { kind: PickKind.Saving, shown: state.queued, inFlight: state.queued, queued: null }, send: state.queued };
    default:
      return assertNever(state, "model pick");
  }
}

/** What the button shows: the newest pick while one is being saved, else what the session's labels say. */
export function shownChoice(state: Pick, fromLabels: ModelChoice): ModelChoice {
  switch (state.kind) {
    case PickKind.Settled:
      return fromLabels;
    case PickKind.Saving:
      return state.shown;
    default:
      return assertNever(state, "model pick");
  }
}

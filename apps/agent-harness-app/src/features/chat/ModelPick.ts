import { assertNever } from "@agent-harness/client-sdk";

import type { ModelChoice } from "./Settings";


export const PickKind = { Settled: "settled", Saving: "saving" } as const;
export type PickKind = (typeof PickKind)[keyof typeof PickKind];

export type Pick =
  | { readonly kind: typeof PickKind.Settled }
  | { readonly kind: typeof PickKind.Saving; readonly shown: ModelChoice; readonly inFlight: ModelChoice; readonly queued: ModelChoice | null };

export const SETTLED: Pick = { kind: PickKind.Settled };

export type PickStep = { readonly state: Pick; readonly send: ModelChoice | null };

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

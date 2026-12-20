import { assertNever } from "@agent-harness/client-sdk";

import { DEFAULT_HARNESS_NAME, INHERIT_HARNESS, harnessChoices } from "../sessions/HarnessChoices";
import type { HarnessChoice } from "../sessions/HarnessChoices";
import type { HarnessWire } from "../settings/HarnessesModel";
import type { HarnessModelsRow } from "./Models";


export const composerHarnessChoices = (wires: readonly HarnessWire[], stored: string | null): readonly HarnessChoice[] => harnessChoices(wires, stored);

export function effectiveHarness(effective: unknown): string {
  const value = typeof effective === "object" && effective !== null ? (effective as Record<string, unknown>)["harness"] : undefined;
  return typeof value === "string" ? value : INHERIT_HARNESS;
}

export function harnessLabel(value: string, wires: readonly HarnessWire[]): { readonly name: string; readonly isDefault: boolean } {
  return value === INHERIT_HARNESS ? { name: DEFAULT_HARNESS_NAME, isDefault: true } : { name: wires.find((wire) => wire.harnessId === value)?.name ?? value, isDefault: false };
}

export function harnessModelRows(models: readonly { readonly harnessId: string; readonly models: HarnessModelsRow["models"] }[], wires: readonly HarnessWire[]): HarnessModelsRow[] {
  return models.map((row) => ({ harnessId: row.harnessId, name: wires.find((wire) => wire.harnessId === row.harnessId)?.name ?? row.harnessId, models: row.models }));
}

export const carryModel = (current: string, listed: readonly string[]): string => (current !== "" && listed.includes(current) ? current : "");

export function layerWithHarness(config: Readonly<Record<string, unknown>>, value: string): Record<string, unknown> {
  const { harness: _old, ...rest } = config;
  void _old;
  return value === INHERIT_HARNESS ? rest : { ...rest, harness: value };
}


export const HarnessPickKind = { Idle: "idle", Saving: "saving", Confirmed: "confirmed", Failed: "failed" } as const;
export type HarnessPickKind = (typeof HarnessPickKind)[keyof typeof HarnessPickKind];

export type HarnessPick =
  | { readonly kind: typeof HarnessPickKind.Idle }
  | { readonly kind: typeof HarnessPickKind.Confirmed; readonly value: string }
  | { readonly kind: typeof HarnessPickKind.Saving; readonly shown: string; readonly inFlight: string; readonly queued: string | null }
  | { readonly kind: typeof HarnessPickKind.Failed; readonly attempted: string };

export const HarnessPickEventType = { Picked: "picked", Saved: "saved", Observed: "observed", SaveFailed: "save_failed" } as const;
export type HarnessPickEventType = (typeof HarnessPickEventType)[keyof typeof HarnessPickEventType];

export type HarnessPickEvent =
  | { readonly type: typeof HarnessPickEventType.Picked; readonly value: string }
  | { readonly type: typeof HarnessPickEventType.Observed; readonly value: string }
  | { readonly type: typeof HarnessPickEventType.Saved; readonly value: string }
  | { readonly type: typeof HarnessPickEventType.SaveFailed; readonly value: string };

export const IDLE_HARNESS_PICK: HarnessPick = { kind: HarnessPickKind.Idle };

export type HarnessPickStep = { readonly state: HarnessPick; readonly send: string | null };

const starting = (value: string): HarnessPickStep => ({ state: { kind: HarnessPickKind.Saving, shown: value, inFlight: value, queued: null }, send: value });

export function reduceHarnessPick(state: HarnessPick, event: HarnessPickEvent): HarnessPickStep {
  switch (state.kind) {
    case HarnessPickKind.Idle:
    case HarnessPickKind.Failed:
      return event.type === HarnessPickEventType.Picked ? starting(event.value) : { state, send: null };
    case HarnessPickKind.Confirmed:
      if (event.type === HarnessPickEventType.Picked) return starting(event.value);
      return event.type === HarnessPickEventType.Observed && event.value === state.value ? { state: IDLE_HARNESS_PICK, send: null } : { state, send: null };
    case HarnessPickKind.Saving: {
      if (event.type === HarnessPickEventType.Picked) {
        return { state: { ...state, shown: event.value, queued: event.value }, send: null };
      }
      if (event.type === HarnessPickEventType.Observed) return { state, send: null };
      if (event.value !== state.inFlight) {
        return { state, send: null };
      }
      if (state.queued !== null) {
        return starting(state.queued);
      }
      return { state: event.type === HarnessPickEventType.Saved ? { kind: HarnessPickKind.Confirmed, value: event.value } : { kind: HarnessPickKind.Failed, attempted: event.value }, send: null };
    }
    default:
      return assertNever(state, "harness pick");
  }
}

export function shownHarness(state: HarnessPick, fromSession: string): string {
  switch (state.kind) {
    case HarnessPickKind.Idle:
    case HarnessPickKind.Failed:
      return fromSession;
    case HarnessPickKind.Saving:
      return state.shown;
    case HarnessPickKind.Confirmed:
      return state.value;
    default:
      return assertNever(state, "harness pick");
  }
}

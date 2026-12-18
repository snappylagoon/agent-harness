import { assertNever } from "@agent-harness/client-sdk";

import { DEFAULT_HARNESS_NAME, INHERIT_HARNESS, harnessChoices } from "../sessions/HarnessChoices";
import type { HarnessChoice } from "../sessions/HarnessChoices";
import type { HarnessWire } from "../settings/HarnessesModel";
import type { HarnessModelsRow } from "./Models";

// The pure part of the composer's Harness selector (docs/APP.md): the choices, the one state of a save, and the rule for the model when the harness changes.
// The harness is the session settings layer key `harness` (not a label); "" (INHERIT_HARNESS) is the default: the key is left out and the session type's own harness runs.

/** The choices of the composer menu: the same rows as the Session settings field (the default, each harness, the stored one even when not ready). */
export const composerHarnessChoices = (wires: readonly HarnessWire[], stored: string | null): readonly HarnessChoice[] => harnessChoices(wires, stored);

/** The harness a session runs on, read from its effective settings: "" (the default loop) when none is set. */
export function effectiveHarness(effective: unknown): string {
  const value = typeof effective === "object" && effective !== null ? (effective as Record<string, unknown>)["harness"] : undefined;
  return typeof value === "string" ? value : INHERIT_HARNESS;
}

/** What is shown for a harness: always its name ("agha" for the unset value), and whether it is the default one (a soft marker goes beside the name). */
export function harnessLabel(value: string, wires: readonly HarnessWire[]): { readonly name: string; readonly isDefault: boolean } {
  return value === INHERIT_HARNESS ? { name: DEFAULT_HARNESS_NAME, isDefault: true } : { name: wires.find((wire) => wire.harnessId === value)?.name ?? value, isDefault: false };
}

/** The `harnesses.models` rows with their display names (from `harnesses.status`; the id when the name is not known). */
export function harnessModelRows(models: readonly { readonly harnessId: string; readonly models: HarnessModelsRow["models"] }[], wires: readonly HarnessWire[]): HarnessModelsRow[] {
  return models.map((row) => ({ harnessId: row.harnessId, name: wires.find((wire) => wire.harnessId === row.harnessId)?.name ?? row.harnessId, models: row.models }));
}

/** The model label after a switch: the current one only when the new list has it, else "" (the harness's own default runs). */
export const carryModel = (current: string, listed: readonly string[]): string => (current !== "" && listed.includes(current) ? current : "");

/** The new layer for a choice: the key is set, or removed for the default. Other keys stay. */
export function layerWithHarness(config: Readonly<Record<string, unknown>>, value: string): Record<string, unknown> {
  const { harness: _old, ...rest } = config;
  void _old;
  return value === INHERIT_HARNESS ? rest : { ...rest, harness: value };
}

// ── the save of a choice ───────────────────────────────────────────────────────
// Idle -> Picked(v) -> Saving{shown v, inFlight v, queued null} (send v)
// Saving -> Picked(w) -> Saving{shown w, queued w} (nothing sent: the newest waits)
// Saving -> Saved(inFlight) -> queued ? Saving{inFlight queued} (send queued) : Confirmed{value}
// Confirmed -> Observed(value) -> Idle; an older observed layer leaves Confirmed unchanged.
// Saving -> SaveFailed(inFlight) -> queued ? Saving{...} (send queued) : Failed{attempted}
// Failed -> Picked(v) -> as Idle. Idle/Failed -> Saved/SaveFailed: dropped. A result for a value that is not the one in flight is dropped (stale).

export const HarnessPickKind = { Idle: "idle", Saving: "saving", Confirmed: "confirmed", Failed: "failed" } as const;
export type HarnessPickKind = (typeof HarnessPickKind)[keyof typeof HarnessPickKind];

export type HarnessPick =
  | { readonly kind: typeof HarnessPickKind.Idle }
  /** The write succeeded; retain its choice until the query observer sees the saved layer. */
  | { readonly kind: typeof HarnessPickKind.Confirmed; readonly value: string }
  /** `shown` is what the button says (the newest pick); `inFlight` is being saved; `queued` is a newer one not sent yet. */
  | { readonly kind: typeof HarnessPickKind.Saving; readonly shown: string; readonly inFlight: string; readonly queued: string | null }
  /** The last save failed: the button shows what the session says again; `attempted` is the value that was refused. */
  | { readonly kind: typeof HarnessPickKind.Failed; readonly attempted: string };

export const HarnessPickEventType = { Picked: "picked", Saved: "saved", Observed: "observed", SaveFailed: "save_failed" } as const;
export type HarnessPickEventType = (typeof HarnessPickEventType)[keyof typeof HarnessPickEventType];

export type HarnessPickEvent =
  | { readonly type: typeof HarnessPickEventType.Picked; readonly value: string }
  | { readonly type: typeof HarnessPickEventType.Observed; readonly value: string }
  | { readonly type: typeof HarnessPickEventType.Saved; readonly value: string }
  | { readonly type: typeof HarnessPickEventType.SaveFailed; readonly value: string };

export const IDLE_HARNESS_PICK: HarnessPick = { kind: HarnessPickKind.Idle };

/** The next state, and the value to save now (null: nothing). */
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

/** What the button shows: the newest pick while saving, else what the session says. */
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

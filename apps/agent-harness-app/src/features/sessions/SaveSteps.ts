import { assertNever } from "@agent-harness/client-sdk";

import { sameDoc } from "../settings/TypeSettings";
import type { Dict } from "../settings/TypeSettings";

// The session settings dialog saves in two calls: the settings layer (`sessions.settings.update`, guarded by `expectedVersion`), then the title and
// labels (`sessions.update`). If the second fails the first is already written, so the dialog is in a state of its own: PartiallySaved holds the
// layer that went through and the version it made. A retry skips the layer step when the layer is still that document, and when the person changed
// the layer meanwhile it writes again with the version the first write made, not the stale one the dialog opened with.

export const SaveKind = { Idle: "idle", Saving: "saving", PartiallySaved: "partially_saved" } as const;
export type SaveKind = (typeof SaveKind)[keyof typeof SaveKind];

export const SaveStep = { Layer: "layer", Session: "session" } as const;
export type SaveStep = (typeof SaveStep)[keyof typeof SaveStep];

export type SaveState =
  | { readonly kind: typeof SaveKind.Idle }
  | { readonly kind: typeof SaveKind.Saving; readonly step: SaveStep; readonly written: { readonly layer: Dict; readonly version: number } | null }
  /** The layer is written (`layer`, as version `version`); the session step is still to do. */
  | { readonly kind: typeof SaveKind.PartiallySaved; readonly layer: Dict; readonly version: number };

export const IDLE_SAVE: SaveState = { kind: SaveKind.Idle };

export const SaveEventType = { BeginLayer: "begin_layer", LayerWritten: "layer_written", BeginSession: "begin_session", Failed: "failed", Done: "done" } as const;
export type SaveEvent =
  | { readonly type: typeof SaveEventType.BeginLayer }
  | { readonly type: typeof SaveEventType.LayerWritten; readonly layer: Dict; readonly version: number }
  | { readonly type: typeof SaveEventType.BeginSession }
  | { readonly type: typeof SaveEventType.Failed }
  | { readonly type: typeof SaveEventType.Done };

const writtenOf = (state: SaveState): { readonly layer: Dict; readonly version: number } | null => (state.kind === SaveKind.PartiallySaved ? { layer: state.layer, version: state.version } : state.kind === SaveKind.Saving ? state.written : null);

export function reduceSave(state: SaveState, event: SaveEvent): SaveState {
  switch (event.type) {
    case SaveEventType.BeginLayer:
      return state.kind === SaveKind.Saving ? state : { kind: SaveKind.Saving, step: SaveStep.Layer, written: writtenOf(state) };
    case SaveEventType.LayerWritten:
      return { kind: SaveKind.PartiallySaved, layer: event.layer, version: event.version };
    case SaveEventType.BeginSession:
      return state.kind === SaveKind.Saving ? state : { kind: SaveKind.Saving, step: SaveStep.Session, written: writtenOf(state) };
    case SaveEventType.Failed: {
      // back to what stands written: a layer that went through stays PartiallySaved, nothing written is Idle
      const written = writtenOf(state);
      return written === null ? IDLE_SAVE : { kind: SaveKind.PartiallySaved, layer: written.layer, version: written.version };
    }
    case SaveEventType.Done:
      return IDLE_SAVE;
    default:
      return assertNever(event, "save event");
  }
}

export type SavePlan = {
  /** The layer to write (the form's document), or null when it is unchanged. */
  readonly layer: Dict | null;
  /** The version of the layer the dialog read. */
  readonly version: number;
  readonly session: boolean;
};

export type SaveCalls = {
  /** Writes the layer guarded by `expectedVersion`; resolves with the version it made. */
  readonly writeLayer: (layer: Dict, expectedVersion: number) => Promise<number>;
  readonly writeSession: () => Promise<void>;
};

export type SaveStore = { current: SaveState };

/** One attempt of the save: the layer when it still has to be written, then the session. A failure leaves the store as the written part left it. */
export async function runSave(store: SaveStore, calls: SaveCalls, plan: SavePlan): Promise<void> {
  const step = (event: SaveEvent): void => {
    store.current = reduceSave(store.current, event);
  };
  const written = writtenOf(store.current);
  try {
    if (plan.layer !== null && !(written !== null && sameDoc(written.layer, plan.layer))) {
      step({ type: SaveEventType.BeginLayer });
      const version = await calls.writeLayer(plan.layer, written === null ? plan.version : written.version);
      step({ type: SaveEventType.LayerWritten, layer: plan.layer, version });
    }
    if (plan.session) {
      step({ type: SaveEventType.BeginSession });
      await calls.writeSession();
    }
    step({ type: SaveEventType.Done });
  } catch (error) {
    step({ type: SaveEventType.Failed });
    throw error;
  }
}

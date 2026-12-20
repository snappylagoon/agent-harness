
export const PartialStateKind = { Idle: "idle", Waiting: "waiting", Running: "running" } as const;
export type PartialStateKind = (typeof PartialStateKind)[keyof typeof PartialStateKind];

export type PartialState =
  | { readonly kind: typeof PartialStateKind.Idle; readonly seq: number; readonly inFlight: number | null }
  | { readonly kind: typeof PartialStateKind.Waiting; readonly seq: number; readonly inFlight: number | null; readonly phraseSeq: number; readonly lastStartMs: number }
  | { readonly kind: typeof PartialStateKind.Running; readonly seq: number; readonly snapshotId: number; readonly phraseSeq: number; readonly startMs: number };

export const idlePartial: PartialState = { kind: PartialStateKind.Idle, seq: 0, inFlight: null };

export const PartialEventKind = { PhraseOpened: "phrase_opened", Frame: "frame", DecodeDone: "decode_done", PhraseClosed: "phrase_closed", Stopped: "stopped" } as const;
export type PartialEventKind = (typeof PartialEventKind)[keyof typeof PartialEventKind];

export type PartialEvent =
  | { readonly kind: typeof PartialEventKind.PhraseOpened; readonly phraseSeq: number; readonly at: number }
  | { readonly kind: typeof PartialEventKind.Frame; readonly at: number; readonly openSamples: number | null; readonly decodeBusy: boolean }
  | { readonly kind: typeof PartialEventKind.DecodeDone; readonly snapshotId: number; readonly text: string | null }
  | { readonly kind: typeof PartialEventKind.PhraseClosed }
  | { readonly kind: typeof PartialEventKind.Stopped };

export const PartialEffectKind = { StartPartial: "start_partial", EmitPartial: "emit_partial", Drop: "drop" } as const;
export type PartialEffectKind = (typeof PartialEffectKind)[keyof typeof PartialEffectKind];

export type PartialEffect =
  | { readonly kind: typeof PartialEffectKind.StartPartial; readonly snapshotId: number }
  | { readonly kind: typeof PartialEffectKind.EmitPartial; readonly text: string; readonly phraseSeq: number }
  | { readonly kind: typeof PartialEffectKind.Drop };

export type PartialConfig = { readonly everyMs: number; readonly maxSamples: number };

export type PartialStep = { readonly state: PartialState; readonly effects: readonly PartialEffect[] };

const NO_EFFECTS: readonly PartialEffect[] = [];
const dropped: readonly PartialEffect[] = [{ kind: PartialEffectKind.Drop }];

const step = (state: PartialState, effects: readonly PartialEffect[] = NO_EFFECTS): PartialStep => ({ state, effects });

function close(state: PartialState): PartialStep {
  return step({ kind: PartialStateKind.Idle, seq: state.seq, inFlight: state.kind === PartialStateKind.Running ? state.snapshotId : state.inFlight });
}

export function reducePartial(state: PartialState, event: PartialEvent, config: PartialConfig): PartialStep {
  switch (event.kind) {
    case PartialEventKind.PhraseOpened:
      return state.kind === PartialStateKind.Idle ? step({ kind: PartialStateKind.Waiting, seq: state.seq, inFlight: state.inFlight, phraseSeq: event.phraseSeq, lastStartMs: event.at }) : step(state);
    case PartialEventKind.Frame: {
      if (state.kind !== PartialStateKind.Waiting || event.openSamples === null || event.decodeBusy || state.inFlight !== null) {
        return step(state);
      }
      if (event.at - state.lastStartMs < config.everyMs || event.openSamples > config.maxSamples) {
        return step(state);
      }
      const snapshotId = state.seq + 1;
      return step({ kind: PartialStateKind.Running, seq: snapshotId, snapshotId, phraseSeq: state.phraseSeq, startMs: event.at }, [{ kind: PartialEffectKind.StartPartial, snapshotId }]);
    }
    case PartialEventKind.DecodeDone:
      if (state.kind === PartialStateKind.Running && state.snapshotId === event.snapshotId) {
        const next: PartialState = { kind: PartialStateKind.Waiting, seq: state.seq, inFlight: null, phraseSeq: state.phraseSeq, lastStartMs: state.startMs };
        return event.text === null || event.text === "" ? step(next) : step(next, [{ kind: PartialEffectKind.EmitPartial, text: event.text, phraseSeq: state.phraseSeq }]);
      }
      return state.kind !== PartialStateKind.Running && state.inFlight === event.snapshotId ? step({ ...state, inFlight: null }, dropped) : step(state, dropped);
    case PartialEventKind.PhraseClosed:
    case PartialEventKind.Stopped:
      return close(state);
  }
}

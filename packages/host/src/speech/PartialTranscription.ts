/**
 * Partial drafts (docs/DICTATION.md), local engines only. While a phrase is open the audio so far is decoded again at most once each `everyMs`
 * and the text goes out as a `partial` event; the `phrase` with the same `phrase_seq` replaces it. A re-decode, not engine streaming. This file is the
 * pure state; `SpeechService` runs the effects.
 *
 * The engine has no abort, so partials are capped: a phrase up to `maxSamples` (10 s), none while a real decode is queued or running (`decodeBusy`),
 * and one decode in flight at a time. `inFlight` is the id of a decode of a closed phrase that has not ended yet: no new one starts until it does.
 *
 * | State    | Event                                            | Next                                  | Effects        |
 * |----------|--------------------------------------------------|---------------------------------------|----------------|
 * | Idle     | PhraseOpened                                     | Waiting(at)                           |                |
 * | Waiting  | Frame, due, fits, not busy, none in flight       | Running                               | StartPartial   |
 * | Waiting  | Frame otherwise                                  | Waiting                               |                |
 * | Running  | Frame                                            | Running                               |                |
 * | Running  | DecodeDone(same id, text)                        | Waiting(start of that decode)         | EmitPartial    |
 * | Running  | DecodeDone(same id, no text)                     | Waiting(start of that decode)         |                |
 * | Running  | PhraseClosed, Stopped                            | Idle, `inFlight` = the id             |                |
 * | any      | DecodeDone of an older id (phrase closed)        | the same, `inFlight` cleared          | Drop           |
 * | Waiting  | PhraseClosed, Stopped                            | Idle                                  |                |
 */

export const PartialStateKind = { Idle: "idle", Waiting: "waiting", Running: "running" } as const;
export type PartialStateKind = (typeof PartialStateKind)[keyof typeof PartialStateKind];

/** `seq`: snapshots taken so far (the next id is `seq + 1`). `inFlight`: the id of a decode of an earlier phrase that has not ended, or null. */
export type PartialState =
  | { readonly kind: typeof PartialStateKind.Idle; readonly seq: number; readonly inFlight: number | null }
  | { readonly kind: typeof PartialStateKind.Waiting; readonly seq: number; readonly inFlight: number | null; readonly phraseSeq: number; readonly lastStartMs: number }
  | { readonly kind: typeof PartialStateKind.Running; readonly seq: number; readonly snapshotId: number; readonly phraseSeq: number; readonly startMs: number };

export const idlePartial: PartialState = { kind: PartialStateKind.Idle, seq: 0, inFlight: null };

export const PartialEventKind = { PhraseOpened: "phrase_opened", Frame: "frame", DecodeDone: "decode_done", PhraseClosed: "phrase_closed", Stopped: "stopped" } as const;
export type PartialEventKind = (typeof PartialEventKind)[keyof typeof PartialEventKind];

export type PartialEvent =
  /** `phraseSeq`: the number the open phrase will get (transcriptions so far + 1). `at`: the clock now. */
  | { readonly kind: typeof PartialEventKind.PhraseOpened; readonly phraseSeq: number; readonly at: number }
  /** `openSamples`: the open phrase so far, or null when there is nothing audible to decode. `decodeBusy`: a real decode is queued or running (or speculating). */
  | { readonly kind: typeof PartialEventKind.Frame; readonly at: number; readonly openSamples: number | null; readonly decodeBusy: boolean }
  /** `text` is null when the decode failed. */
  | { readonly kind: typeof PartialEventKind.DecodeDone; readonly snapshotId: number; readonly text: string | null }
  | { readonly kind: typeof PartialEventKind.PhraseClosed }
  | { readonly kind: typeof PartialEventKind.Stopped };

export const PartialEffectKind = { StartPartial: "start_partial", EmitPartial: "emit_partial", Drop: "drop" } as const;
export type PartialEffectKind = (typeof PartialEffectKind)[keyof typeof PartialEffectKind];

export type PartialEffect =
  | { readonly kind: typeof PartialEffectKind.StartPartial; readonly snapshotId: number }
  | { readonly kind: typeof PartialEffectKind.EmitPartial; readonly text: string; readonly phraseSeq: number }
  /** A result that came too late or is stale: nothing is sent. */
  | { readonly kind: typeof PartialEffectKind.Drop };

export type PartialConfig = { readonly everyMs: number; readonly maxSamples: number };

export type PartialStep = { readonly state: PartialState; readonly effects: readonly PartialEffect[] };

const NO_EFFECTS: readonly PartialEffect[] = [];
const dropped: readonly PartialEffect[] = [{ kind: PartialEffectKind.Drop }];

const step = (state: PartialState, effects: readonly PartialEffect[] = NO_EFFECTS): PartialStep => ({ state, effects });

/** The phrase is over: back to Idle; a decode still running stays marked in flight. */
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
      // the phrase closed while it ran: the real phrase replaces it; only the in-flight mark is cleared
      return state.kind !== PartialStateKind.Running && state.inFlight === event.snapshotId ? step({ ...state, inFlight: null }, dropped) : step(state, dropped);
    case PartialEventKind.PhraseClosed:
    case PartialEventKind.Stopped:
      return close(state);
  }
}

import { SPEECH_FRAME_MS, SPEECH_SAMPLE_RATE, SpeechEarly } from "@agent-harness/core";


export const EARLY_MS = 250;
export const EARLY_MAX_PHRASE_MS = 8000;
export const EARLY_QUIET_FRAMES = Math.ceil(EARLY_MS / SPEECH_FRAME_MS);

export const EarlyStateKind = { Idle: "idle", Open: "open", Speculating: "speculating", Ready: "ready", Spent: "spent" } as const;
export type EarlyStateKind = (typeof EarlyStateKind)[keyof typeof EarlyStateKind];

export type EarlyState =
  | { readonly kind: typeof EarlyStateKind.Idle; readonly seq: number; readonly inFlight: number | null }
  | { readonly kind: typeof EarlyStateKind.Open; readonly seq: number; readonly inFlight: number | null; readonly quietFrames: number }
  | { readonly kind: typeof EarlyStateKind.Spent; readonly seq: number; readonly inFlight: null }
  | { readonly kind: typeof EarlyStateKind.Speculating; readonly seq: number; readonly snapshotId: number; readonly snapshotSamples: number; readonly since: number }
  | { readonly kind: typeof EarlyStateKind.Ready; readonly seq: number; readonly snapshotId: number; readonly snapshotSamples: number; readonly since: number; readonly text: string };

export const idleEarly: EarlyState = { kind: EarlyStateKind.Idle, seq: 0, inFlight: null };

export const EarlyEventKind = { PhraseOpened: "phrase_opened", FrameSpeech: "frame_speech", FrameQuiet: "frame_quiet", DecodeDone: "decode_done", PhraseClosed: "phrase_closed", Stopped: "stopped" } as const;
export type EarlyEventKind = (typeof EarlyEventKind)[keyof typeof EarlyEventKind];

export const PhraseCloseReason = { Hangover: "hangover", Max: "max", Flush: "flush" } as const;
export type PhraseCloseReason = (typeof PhraseCloseReason)[keyof typeof PhraseCloseReason];

export type EarlyEvent =
  | { readonly kind: typeof EarlyEventKind.PhraseOpened }
  | { readonly kind: typeof EarlyEventKind.FrameSpeech }
  | { readonly kind: typeof EarlyEventKind.FrameQuiet; readonly snapshotSamples: number | null; readonly at: number }
  | { readonly kind: typeof EarlyEventKind.DecodeDone; readonly snapshotId: number; readonly text: string | null }
  | { readonly kind: typeof EarlyEventKind.PhraseClosed; readonly reason: PhraseCloseReason }
  | { readonly kind: typeof EarlyEventKind.Stopped };

export const EarlyEffectKind = { StartSpeculation: "start_speculation", DiscardSpeculation: "discard_speculation", AwaitResult: "await_result", UseResult: "use_result" } as const;
export type EarlyEffectKind = (typeof EarlyEffectKind)[keyof typeof EarlyEffectKind];

export type EarlyEffect =
  | { readonly kind: typeof EarlyEffectKind.StartSpeculation; readonly snapshotId: number; readonly snapshotSamples: number }
  | { readonly kind: typeof EarlyEffectKind.DiscardSpeculation }
  | { readonly kind: typeof EarlyEffectKind.AwaitResult; readonly snapshotId: number; readonly snapshotSamples: number; readonly since: number }
  | { readonly kind: typeof EarlyEffectKind.UseResult; readonly snapshotId: number; readonly snapshotSamples: number; readonly since: number; readonly text: string };

export type EarlyConfig = { readonly local: boolean; readonly early: SpeechEarly };

export type EarlyStep = { readonly state: EarlyState; readonly effects: readonly EarlyEffect[] };

const NO_EFFECTS: readonly EarlyEffect[] = [];
const discard: readonly EarlyEffect[] = [{ kind: EarlyEffectKind.DiscardSpeculation }];

const step = (state: EarlyState, effects: readonly EarlyEffect[] = NO_EFFECTS): EarlyStep => ({ state, effects });

function inFlightOf(state: EarlyState): number | null {
  return state.kind === EarlyStateKind.Speculating ? state.snapshotId : state.kind === EarlyStateKind.Ready ? null : state.inFlight;
}

function reopen(state: EarlyState): EarlyStep {
  const effects = state.kind === EarlyStateKind.Speculating || state.kind === EarlyStateKind.Ready ? discard : NO_EFFECTS;
  return step({ kind: EarlyStateKind.Open, seq: state.seq, inFlight: inFlightOf(state), quietFrames: 0 }, effects);
}

export function reduceEarly(state: EarlyState, event: EarlyEvent, config: EarlyConfig): EarlyStep {
  switch (event.kind) {
    case EarlyEventKind.PhraseOpened:
      if (state.kind !== EarlyStateKind.Idle || !config.local || config.early !== SpeechEarly.Auto) {
        return step(state);
      }
      return step({ kind: EarlyStateKind.Open, seq: state.seq, inFlight: state.inFlight, quietFrames: 0 });
    case EarlyEventKind.FrameSpeech:
      return state.kind === EarlyStateKind.Idle || state.kind === EarlyStateKind.Spent ? step(state) : reopen(state);
    case EarlyEventKind.FrameQuiet: {
      if (state.kind === EarlyStateKind.Speculating) {
        return reopen(state);
      }
      if (state.kind !== EarlyStateKind.Open) {
        return step(state);
      }
      const quietFrames = state.quietFrames + 1;
      const fits = event.snapshotSamples !== null && (event.snapshotSamples * 1000) / SPEECH_SAMPLE_RATE <= EARLY_MAX_PHRASE_MS;
      if (quietFrames < EARLY_QUIET_FRAMES || !fits || state.inFlight !== null || event.snapshotSamples === null) {
        return step({ ...state, quietFrames });
      }
      const snapshotId = state.seq + 1;
      return step({ kind: EarlyStateKind.Speculating, seq: snapshotId, snapshotId, snapshotSamples: event.snapshotSamples, since: event.at }, [
        { kind: EarlyEffectKind.StartSpeculation, snapshotId, snapshotSamples: event.snapshotSamples },
      ]);
    }
    case EarlyEventKind.DecodeDone: {
      if (state.kind === EarlyStateKind.Speculating && state.snapshotId === event.snapshotId) {
        return event.text === null
          ? step({ kind: EarlyStateKind.Spent, seq: state.seq, inFlight: null }, discard)
          : step({ kind: EarlyStateKind.Ready, seq: state.seq, snapshotId: state.snapshotId, snapshotSamples: state.snapshotSamples, since: state.since, text: event.text });
      }
      return state.kind === EarlyStateKind.Idle || state.kind === EarlyStateKind.Open
        ? step(state.inFlight === event.snapshotId ? { ...state, inFlight: null } : state)
        : step(state);
    }
    case EarlyEventKind.PhraseClosed: {
      const usable = event.reason !== PhraseCloseReason.Max;
      if (state.kind === EarlyStateKind.Speculating) {
        const { snapshotId, snapshotSamples, since } = state;
        return usable
          ? step({ kind: EarlyStateKind.Idle, seq: state.seq, inFlight: null }, [{ kind: EarlyEffectKind.AwaitResult, snapshotId, snapshotSamples, since }])
          : step({ kind: EarlyStateKind.Idle, seq: state.seq, inFlight: snapshotId }, discard);
      }
      if (state.kind === EarlyStateKind.Ready) {
        const { snapshotId, snapshotSamples, since, text } = state;
        return step({ kind: EarlyStateKind.Idle, seq: state.seq, inFlight: null }, usable ? [{ kind: EarlyEffectKind.UseResult, snapshotId, snapshotSamples, since, text }] : discard);
      }
      return step({ kind: EarlyStateKind.Idle, seq: state.seq, inFlight: state.inFlight });
    }
    case EarlyEventKind.Stopped:
      return state.kind === EarlyStateKind.Speculating
        ? step({ kind: EarlyStateKind.Idle, seq: state.seq, inFlight: state.snapshotId }, discard)
        : state.kind === EarlyStateKind.Ready
          ? step({ kind: EarlyStateKind.Idle, seq: state.seq, inFlight: null }, discard)
          : step({ kind: EarlyStateKind.Idle, seq: state.seq, inFlight: state.inFlight });
  }
}

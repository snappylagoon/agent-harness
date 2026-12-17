import { SPEECH_FRAME_MS } from "@agent-harness/core";

/**
 * Phrase cutting (docs/DICTATION.md). A `Vad` says whether one frame holds speech; `VadCutter` is the pure state that turns frames into
 * phrases: a phrase opens at the first speech frame, closes after `hangoverFrames` of silence (0.6 s), and the rest is flushed at stop.
 * Built here: `EnergyVad` (RMS threshold), pure and used in tests. A Silero VAD is a later swap-in behind the same `Vad` interface.
 */
export interface Vad {
  isSpeech(frame: Float32Array): boolean;
}

/** Speech when the frame's RMS is at or above the threshold. */
export class EnergyVad implements Vad {
  constructor(private readonly threshold = 0.01) {}

  isSpeech(frame: Float32Array): boolean {
    if (frame.length === 0) {
      return false;
    }
    let sum = 0;
    for (const sample of frame) {
      sum += sample * sample;
    }
    return Math.sqrt(sum / frame.length) >= this.threshold;
  }
}

export type VadCutterOptions = {
  /** Silent frames that close a phrase (default 0.6 s of frames). */
  readonly hangoverFrames: number;
  /** A phrase with fewer speech frames than this is dropped as a click (default 2). */
  readonly minSpeechFrames: number;
  /** The phrase is closed at this length even when the person does not pause (default 30 s of frames). */
  readonly maxPhraseFrames: number;
  /** Silent frames kept before the first speech frame, so a word's start is not cut (default 1). */
  readonly preRollFrames: number;
};

export const DEFAULT_VAD_CUTTER: VadCutterOptions = {
  hangoverFrames: Math.round(600 / SPEECH_FRAME_MS),
  minSpeechFrames: 2,
  maxPhraseFrames: Math.round(30_000 / SPEECH_FRAME_MS),
  preRollFrames: 1,
};

/**
 * The cutter. Phases: Idle (no phrase open: the last `preRollFrames` silent frames are kept) and Open (a phrase collects frames, counting speech
 * frames and the silent run). Transitions: Idle + speech -> Open; Open + silence run reaching the hangover -> close, Idle; Open at the maximum
 * length -> close, Idle; flush -> close, Idle. A closed phrase is emitted only with `minSpeechFrames` speech frames and without its silent tail.
 */
export class VadCutter {
  private readonly options: VadCutterOptions;
  private preRoll: Float32Array[] = [];
  private open: Float32Array[] | null = null;
  private speechFrames = 0;
  private silentRun = 0;
  /** Frames of the open phrase up to its last speech frame (what a close keeps). */
  private keepFrames = 0;
  private lastSpeech = false;

  constructor(
    private readonly vad: Vad,
    options: Partial<VadCutterOptions> = {},
  ) {
    this.options = { ...DEFAULT_VAD_CUTTER, ...options };
  }

  get isOpen(): boolean {
    return this.open !== null;
  }

  /** Whether the last frame pushed was speech (read-only; a measure hook, it changes no cut decision). */
  get lastFrameWasSpeech(): boolean {
    return this.lastSpeech;
  }

  /** One frame in; the phrase it closed, if any. */
  push(frame: Float32Array): Float32Array | null {
    const speech = this.vad.isSpeech(frame);
    this.lastSpeech = speech;
    if (this.open === null) {
      if (!speech) {
        this.preRoll.push(frame);
        if (this.preRoll.length > this.options.preRollFrames) {
          this.preRoll.shift();
        }
        return null;
      }
      this.open = [...this.preRoll];
      this.preRoll = [];
      this.speechFrames = 0;
      this.silentRun = 0;
      this.keepFrames = this.open.length;
    }
    this.open.push(frame);
    if (speech) {
      this.speechFrames += 1;
      this.silentRun = 0;
      this.keepFrames = this.open.length;
    } else {
      this.silentRun += 1;
    }
    if (this.silentRun >= this.options.hangoverFrames || this.open.length >= this.options.maxPhraseFrames) {
      return this.close();
    }
    return null;
  }

  /** The phrase still open at the end of the audio, if any. */
  flush(): Float32Array | null {
    return this.open === null ? null : this.close();
  }

  private close(): Float32Array | null {
    const frames = (this.open ?? []).slice(0, this.keepFrames);
    const enough = this.speechFrames >= this.options.minSpeechFrames;
    this.open = null;
    this.speechFrames = 0;
    this.silentRun = 0;
    this.keepFrames = 0;
    return enough ? joinFrames(frames) : null;
  }
}

export function joinFrames(frames: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(frames.reduce((total, frame) => total + frame.length, 0));
  let at = 0;
  for (const frame of frames) {
    out.set(frame, at);
    at += frame.length;
  }
  return out;
}

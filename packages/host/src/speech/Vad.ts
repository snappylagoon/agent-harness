import { SPEECH_FRAME_MS, SPEECH_SAMPLE_RATE } from "@agent-harness/core";

/**
 * Phrase cutting (docs/DICTATION.md). A `Vad` says whether one frame holds speech; `VadCutter` is the pure state that turns frames into
 * phrases: a phrase opens at the first speech frame, closes after `hangoverFrames` of silence (0.6 s), and the rest is flushed at stop.
 * Built here: `EnergyVad` (RMS threshold), pure and used in tests. A Silero VAD is a later swap-in behind the same `Vad` interface.
 */
export interface Vad {
  /** `context.phraseOpen` is supplied by `VadCutter`: whether a phrase is open before this frame. A detector may ignore it. */
  isSpeech(frame: Float32Array, context?: VadContext): boolean;
  /** Called by `VadCutter` when the steady-noise escape closed a phrase: the noise level (dBFS) the detector should treat as its new floor. Optional. */
  adoptNoise?(levelDb: number): void;
}

export type VadContext = { readonly phraseOpen: boolean };

/** The level of an empty or silent frame in dBFS. */
export const SILENCE_DB = -100;

/** The level of a frame in dBFS (20 log10 of the RMS), never below `SILENCE_DB`. */
export function frameLevelDb(frame: Float32Array): number {
  if (frame.length === 0) {
    return SILENCE_DB;
  }
  let sum = 0;
  for (const sample of frame) {
    sum += sample * sample;
  }
  const rms = Math.sqrt(sum / frame.length);
  return rms <= 0 ? SILENCE_DB : Math.max(SILENCE_DB, 20 * Math.log10(rms));
}

export type AdaptiveVadOptions = {
  /** Speech is this many dB above the noise floor (default 12). */
  readonly marginDb: number;
  /** Never speech below this level, whatever the floor (default -45 dBFS). */
  readonly minDb: number;
  /** The floor before any frame was seen: conservative, so a quiet start does not open phrases (default -55 dBFS). */
  readonly startFloorDb: number;
  /** The weight of a new idle frame in the floor (default 0.05: `floor = 0.95 floor + 0.05 level`). */
  readonly floorRate: number;
};

export const DEFAULT_ADAPTIVE_VAD: AdaptiveVadOptions = { marginDb: 12, minDb: -45, startFloorDb: -55, floorRate: 0.05 };

/**
 * Speech when the frame's level is above `max(minDb, floor + marginDb)`. The floor follows the room: it is updated ONLY by frames that are not speech
 * and only while no phrase is open (`context.phraseOpen` false), so speech never raises it. Steady noise that is itself judged speech is handled by
 * the cutter's noise escape, which calls `adoptNoise`.
 */
export class AdaptiveEnergyVad implements Vad {
  private readonly options: AdaptiveVadOptions;
  private floorDb: number;

  constructor(options: Partial<AdaptiveVadOptions> = {}) {
    this.options = { ...DEFAULT_ADAPTIVE_VAD, ...options };
    this.floorDb = this.options.startFloorDb;
  }

  /** The noise floor now, in dBFS. */
  get noiseFloorDb(): number {
    return this.floorDb;
  }

  isSpeech(frame: Float32Array, context: VadContext = { phraseOpen: false }): boolean {
    const level = frameLevelDb(frame);
    const speech = level > Math.max(this.options.minDb, this.floorDb + this.options.marginDb);
    if (!speech && !context.phraseOpen) {
      this.floorDb = (1 - this.options.floorRate) * this.floorDb + this.options.floorRate * level;
    }
    return speech;
  }

  adoptNoise(levelDb: number): void {
    this.floorDb = levelDb;
  }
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
  /** Steady-noise escape; absent = off (see `NoiseEscape`). */
  readonly noiseEscape?: NoiseEscape | undefined;
};

/**
 * Steady-noise escape: an open phrase whose last `frames` speech frames all stay within `maxLevelSpreadDb` of each other (a fan or hum: speech
 * varies by syllable) is closed without that steady run, and the detector is told the noise level so it returns to idle.
 */
export type NoiseEscape = {
  readonly frames: number;
  readonly maxLevelSpreadDb: number;
};

export const DEFAULT_NOISE_ESCAPE: NoiseEscape = { frames: 10, maxLevelSpreadDb: 4 };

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
  /** The run of consecutive speech frames of the open phrase that stay within the spread: where it began (frame index), how long, its level range. */
  private steady: { start: number; count: number; minDb: number; maxDb: number; sumDb: number } | null = null;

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

  /** The audio of the open phrase so far, without its quiet tail (what a close would return now), or null when none is open or it has too little speech. Read-only. */
  peek(): Float32Array | null {
    return this.open === null || this.speechFrames < this.options.minSpeechFrames ? null : joinFrames(this.open.slice(0, this.keepFrames));
  }

  /** One frame in; the phrase it closed, if any. */
  push(frame: Float32Array): Float32Array | null {
    const speech = this.vad.isSpeech(frame, { phraseOpen: this.open !== null });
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
      if (this.options.noiseEscape !== undefined && this.trackSteady(frame, this.options.noiseEscape)) {
        return this.escapeNoise();
      }
    } else {
      this.silentRun += 1;
      this.steady = null;
    }
    if (this.silentRun >= this.options.hangoverFrames || this.open.length >= this.options.maxPhraseFrames) {
      return this.close();
    }
    return null;
  }

  /** Adds the speech frame just pushed to the steady run; true when the run reached the escape length. */
  private trackSteady(frame: Float32Array, escape: NoiseEscape): boolean {
    const level = frameLevelDb(frame);
    const run = this.steady;
    const index = (this.open?.length ?? 1) - 1;
    if (run === null || Math.max(run.maxDb, level) - Math.min(run.minDb, level) > escape.maxLevelSpreadDb) {
      this.steady = { start: index, count: 1, minDb: level, maxDb: level, sumDb: level };
      return false;
    }
    run.count += 1;
    run.minDb = Math.min(run.minDb, level);
    run.maxDb = Math.max(run.maxDb, level);
    run.sumDb += level;
    return run.count >= escape.frames;
  }

  /** Closes the phrase before the steady run and tells the detector the noise level. */
  private escapeNoise(): Float32Array | null {
    const run = this.steady;
    if (run === null) {
      return this.close();
    }
    this.keepFrames = run.start;
    this.speechFrames -= run.count;
    this.vad.adoptNoise?.(run.sumDb / run.count);
    return this.close();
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
    this.steady = null;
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

/** The window of the silence guard in milliseconds and its level: a phrase with no window above the level is not worth an engine call. */
export const SILENCE_GUARD_WINDOW_MS = 30;
export const SILENCE_GUARD_DB = -55;

/** Whether at least one window of `windowMs` of the phrase is louder than `thresholdDb` (a trailing partial window counts). An empty phrase has none. */
export function hasAudibleWindow(phrase: Float32Array, thresholdDb = SILENCE_GUARD_DB, windowMs = SILENCE_GUARD_WINDOW_MS): boolean {
  const size = Math.max(1, Math.round((SPEECH_SAMPLE_RATE * windowMs) / 1000));
  for (let at = 0; at < phrase.length; at += size) {
    if (frameLevelDb(phrase.subarray(at, at + size)) > thresholdDb) {
      return true;
    }
  }
  return false;
}

import { SPEECH_FRAME_MS, SPEECH_SAMPLE_RATE } from "@agent-harness/core";

export interface Vad {
  isSpeech(frame: Float32Array, context?: VadContext): boolean;
  adoptNoise?(levelDb: number): void;
}

export type VadContext = { readonly phraseOpen: boolean };

export const SILENCE_DB = -100;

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
  readonly marginDb: number;
  readonly minDb: number;
  readonly startFloorDb: number;
  readonly floorRate: number;
};

export const DEFAULT_ADAPTIVE_VAD: AdaptiveVadOptions = { marginDb: 12, minDb: -45, startFloorDb: -55, floorRate: 0.05 };

export class AdaptiveEnergyVad implements Vad {
  private readonly options: AdaptiveVadOptions;
  private floorDb: number;

  constructor(options: Partial<AdaptiveVadOptions> = {}) {
    this.options = { ...DEFAULT_ADAPTIVE_VAD, ...options };
    this.floorDb = this.options.startFloorDb;
  }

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
  readonly hangoverFrames: number;
  readonly minSpeechFrames: number;
  readonly maxPhraseFrames: number;
  readonly preRollFrames: number;
  readonly noiseEscape?: NoiseEscape | undefined;
};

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

export class VadCutter {
  private readonly options: VadCutterOptions;
  private preRoll: Float32Array[] = [];
  private open: Float32Array[] | null = null;
  private speechFrames = 0;
  private silentRun = 0;
  private keepFrames = 0;
  private lastSpeech = false;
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

  get lastFrameWasSpeech(): boolean {
    return this.lastSpeech;
  }

  peek(): Float32Array | null {
    return this.open === null || this.speechFrames < this.options.minSpeechFrames ? null : joinFrames(this.open.slice(0, this.keepFrames));
  }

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

export const SILENCE_GUARD_WINDOW_MS = 30;
export const SILENCE_GUARD_DB = -55;

export function hasAudibleWindow(phrase: Float32Array, thresholdDb = SILENCE_GUARD_DB, windowMs = SILENCE_GUARD_WINDOW_MS): boolean {
  const size = Math.max(1, Math.round((SPEECH_SAMPLE_RATE * windowMs) / 1000));
  for (let at = 0; at < phrase.length; at += size) {
    if (frameLevelDb(phrase.subarray(at, at + size)) > thresholdDb) {
      return true;
    }
  }
  return false;
}

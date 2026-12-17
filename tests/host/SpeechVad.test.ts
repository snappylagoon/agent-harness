import { describe, expect, test } from "bun:test";

import { AdaptiveEnergyVad, EnergyVad, VadCutter, hasAudibleWindow } from "@agent-harness/host/speech/Vad";

// Phrase cutting: frames of 100 ms in, phrases out. A frame is "S" (speech) or "." (silence); the cutter is configured small so a table stays short.

const frame = (speech: boolean): Float32Array => new Float32Array(1600).fill(speech ? 0.2 : 0);
const OPTIONS = { hangoverFrames: 3, minSpeechFrames: 2, maxPhraseFrames: 8, preRollFrames: 1 };

/** Runs the pattern; the closed phrases' lengths in frames, then the flushed one (or null). */
function cut(pattern: string): { closed: readonly number[]; flushed: number | null } {
  const cutter = new VadCutter(new EnergyVad(), OPTIONS);
  const closed: number[] = [];
  for (const symbol of pattern) {
    const phrase = cutter.push(frame(symbol === "S"));
    if (phrase !== null) {
      closed.push(phrase.length / 1600);
    }
  }
  const rest = cutter.flush();
  return { closed, flushed: rest === null ? null : rest.length / 1600 };
}

describe("VadCutter", () => {
  test.each([
    { name: "silence only", pattern: "......", closed: [], flushed: null },
    { name: "a phrase closes after the hangover, trailing silence cut, one pre-roll frame kept", pattern: ".SSS...", closed: [4], flushed: null },
    { name: "a short pause inside a phrase does not close it", pattern: "SS.SS...", closed: [5], flushed: null },
    { name: "the phrase still open at the end is flushed", pattern: "SSSS", closed: [], flushed: 4 },
    { name: "a single click is dropped", pattern: "S......", closed: [], flushed: null },
    { name: "two phrases", pattern: "SS...SS...", closed: [2, 2], flushed: null },
    { name: "a long phrase closes at the maximum length", pattern: "SSSSSSSSSS", closed: [8], flushed: 2 },
  ])("$name", ({ pattern, closed, flushed }) => {
    expect(cut(pattern)).toEqual({ closed, flushed });
  });

  test.each([
    { name: "loud", level: 0.2, speech: true },
    { name: "below the threshold", level: 0.001, speech: false },
  ])("EnergyVad: $name", ({ level, speech }) => {
    expect(new EnergyVad().isSpeech(new Float32Array(100).fill(level))).toBe(speech);
  });
});

// Synthetic audio: seeded noise at a level in dBFS, hum, and a soft speech-like envelope (a tone whose level moves by syllable). No fixtures.

function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const amp = (db: number): number => 10 ** (db / 20);
/** White noise whose RMS is `db` dBFS. */
const noise = (rng: () => number, db: number): Float32Array => Float32Array.from({ length: 1600 }, () => (rng() * 2 - 1) * Math.sqrt(3) * amp(db));
/** A 120 Hz hum at `db` dBFS RMS. */
const hum = (db: number): Float32Array => Float32Array.from({ length: 1600 }, (_, i) => Math.sqrt(2) * amp(db) * Math.sin((2 * Math.PI * 120 * i) / 16000));
/** Speech-like: a tone at `db` RMS in a frame, the level moved by `swingDb` per frame index (syllables). */
const speechLike = (index: number, db: number, swingDb: number): Float32Array =>
  Float32Array.from({ length: 1600 }, (_, i) => Math.sqrt(2) * amp(db + swingDb * Math.sin(index * 1.3)) * Math.sin((2 * Math.PI * 220 * i) / 16000));

describe("AdaptiveEnergyVad", () => {
  const verdicts = (vad: AdaptiveEnergyVad, frames: readonly Float32Array[]): boolean[] => frames.map((f) => vad.isSpeech(f, { phraseOpen: false }));

  test.each([
    { name: "quiet room: speech at -30 dB is speech, the room is not", room: -70, speechDb: -30, energy: true },
    { name: "noisy room (-48 dB): speech at -30 dB is speech, the room is not", room: -48, speechDb: -30, energy: true },
    { name: "soft speaker (-43 dB, below the fixed threshold) is speech", room: -70, speechDb: -43, energy: false },
  ])("$name", ({ room, speechDb, energy }) => {
    const rng = prng(1);
    const vad = new AdaptiveEnergyVad();
    const idle = verdicts(vad, Array.from({ length: 60 }, () => noise(rng, room)));
    expect(idle.slice(20).includes(true)).toBe(false);
    expect(vad.isSpeech(speechLike(0, speechDb, 0), { phraseOpen: false })).toBe(true);
    expect(new EnergyVad().isSpeech(speechLike(0, speechDb, 0))).toBe(energy);
  });

  test("the floor follows rising noise while idle", () => {
    const rng = prng(2);
    const vad = new AdaptiveEnergyVad();
    const out = verdicts(vad, Array.from({ length: 120 }, (_, i) => noise(rng, -65 + i * 0.1)));
    expect(out.includes(true)).toBe(false);
    expect(vad.noiseFloorDb).toBeGreaterThan(-60);
  });

  test("speech after hum: the hum sets the floor, the speech above it is heard", () => {
    const vad = new AdaptiveEnergyVad();
    verdicts(vad, Array.from({ length: 80 }, () => hum(-50)));
    expect(vad.noiseFloorDb).toBeCloseTo(-50, 0);
    expect(vad.isSpeech(speechLike(0, -28, 0), { phraseOpen: false })).toBe(true);
  });

  test("speech and an open phrase never raise the floor", () => {
    const vad = new AdaptiveEnergyVad();
    const before = vad.noiseFloorDb;
    vad.isSpeech(speechLike(0, -20, 0), { phraseOpen: false });
    vad.isSpeech(noise(prng(3), -60), { phraseOpen: true });
    expect(vad.noiseFloorDb).toBe(before);
  });
});

describe("VadCutter noise escape", () => {
  const ESCAPE = { frames: 5, maxLevelSpreadDb: 3 };
  const run = (frames: readonly Float32Array[]): { closed: number[]; open: boolean } => {
    const cutter = new VadCutter(new AdaptiveEnergyVad(), { hangoverFrames: 3, minSpeechFrames: 2, maxPhraseFrames: 1000, preRollFrames: 0, noiseEscape: ESCAPE });
    const closed: number[] = [];
    for (const f of frames) {
      const phrase = cutter.push(f);
      if (phrase !== null) {
        closed.push(phrase.length / 1600);
      }
    }
    return { closed, open: cutter.isOpen };
  };
  const words = (count: number): Float32Array[] => Array.from({ length: count }, (_, i) => speechLike(i, -25, 8));
  const quietRoom = (rng: () => number): Float32Array[] => Array.from({ length: 10 }, () => noise(rng, -70));

  test("a steady fan after speech closes the phrase without the fan, and the detector returns to idle", () => {
    const rng = prng(4);
    const out = run([...quietRoom(rng), ...words(6), ...Array.from({ length: 12 }, () => hum(-30))]);
    expect(out.closed).toEqual([6]);
    expect(out.open).toBe(false);
  });

  test("speech that varies by syllable does not trigger it", () => {
    const rng = prng(5);
    const out = run([...quietRoom(rng), ...words(30)]);
    expect(out.closed).toEqual([]);
    expect(out.open).toBe(true);
  });
});

describe("hasAudibleWindow", () => {
  test.each([
    { name: "digital silence", phrase: new Float32Array(4800), audible: false },
    { name: "a noise floor at -70 dB", phrase: noise(prng(6), -70), audible: false },
    { name: "one 30 ms burst at -30 dB inside silence", phrase: Float32Array.from({ length: 4800 }, (_, i) => (i >= 960 && i < 1440 ? 0.0316 * Math.sin(i) : 0)), audible: true },
    { name: "empty", phrase: new Float32Array(0), audible: false },
  ])("$name", ({ phrase, audible }) => {
    expect(hasAudibleWindow(phrase)).toBe(audible);
  });
});

// Offline replay of dictation (docs/specs/2026-12-17-faster-dictation-plan.md, step d0). Pure and deterministic: no engine, no microphone, no network, no binary fixtures.
//
//   bun scripts/SpeechReplay.ts --final   writes the before and after report (docs/specs/reports/2026-12-17-dictation-speed-report.md)
//   bun scripts/SpeechReplay.ts      writes docs/specs/reports/data/2026-12-17-dictation-speed-baseline.json and the report next to it (.md)
//
// Clips are generated in code from a seed: words are soft speech-like bursts (a 120 to 300 Hz tone with harmonics and a syllable-rate amplitude modulation), between them
// a noise floor (and, in one scenario, a steady hum). The frames (100 ms of PCM16, 16 kHz) go through the real `SpeechService` with a fake clock and a stand-in
// `transcribe`. The stand-in finds the phrase it was given inside the clip by comparing samples at frame offsets, returns the words of the script whose centre lies in
// that phrase, and advances the fake clock by its latency. The clocks come from the `onPhraseTiming` hook of the service (plan, section 4.1).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { SPEECH_FRAME_MS, SPEECH_SAMPLE_RATE, SpeechEarly, SpeechVad } from "@agent-harness/core/Speech";
import { bytesToBase64, decodeWav } from "@agent-harness/core/Wav";
import { SpeechService } from "@agent-harness/host/speech/SpeechService";
import type { PhraseTiming } from "@agent-harness/host/speech/SpeechService";
import { DEFAULT_ADAPTIVE_VAD, DEFAULT_NOISE_ESCAPE, DEFAULT_VAD_CUTTER, EnergyVad } from "@agent-harness/host/speech/Vad";
import type { Vad } from "@agent-harness/host/speech/Vad";

export const FRAME_SAMPLES = (SPEECH_SAMPLE_RATE * SPEECH_FRAME_MS) / 1000;
const SAMPLES_PER_MS = SPEECH_SAMPLE_RATE / 1000;

/** Seeded PRNG (mulberry32): the same seed gives the same numbers. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Scenarios and clips

export type ClipWord = { readonly text: string; readonly startMs: number; readonly endMs: number };
/** The gap after word `afterWord` (for the last word: the silence at the end of the clip). `mustCut`: the script says the phrase must close here. */
export type ClipPause = { readonly afterWord: number; readonly ms: number; readonly mustCut: boolean };
export type Clip = {
  readonly scenario: string;
  readonly seed: number;
  /** PCM16 mono 16 kHz, a whole number of frames. */
  readonly samples: Int16Array;
  readonly words: readonly ClipWord[];
  readonly pauses: readonly ClipPause[];
  readonly expectedText: string;
  /** Phrases the script expects (the must-cut gaps, the last one included). */
  readonly expectedPhrases: number;
};

type Range = readonly [number, number];
type Sentence = { readonly words: readonly string[]; /** Gap between two words of this sentence, in ms. */ readonly innerPauseMs: Range };
type Hum = { readonly hz: number; readonly db: number };
export type Scenario = {
  readonly name: string;
  readonly what: string;
  readonly sentences: readonly Sentence[];
  /** Silence between two sentences (must cut). */
  readonly betweenMs: Range;
  readonly leadMs: number;
  readonly trailMs: number;
  /** Level of a word, RMS in dBFS. */
  readonly speechDb: number;
  /** Noise floor, RMS in dBFS, and its slow level wobble in dB (a fan, traffic). */
  readonly noiseDb: number;
  readonly noiseWobbleDb: number;
  /** A steady hum that starts when the last word ends and goes on to the end of the clip. */
  readonly humAfterSpeech?: Hum;
};

const SENTENCE_A = ["the", "quick", "brown", "fox", "jumps"] as const;
const SENTENCE_B = ["over", "the", "lazy", "dog", "today"] as const;
const NATURAL_GAP: Range = [60, 120];

export const SCENARIOS: readonly Scenario[] = [
  { name: "quiet-room", what: "Normal voice, very low noise floor, two sentences one second apart.", sentences: [{ words: SENTENCE_A, innerPauseMs: NATURAL_GAP }, { words: SENTENCE_B, innerPauseMs: NATURAL_GAP }], betweenMs: [900, 1200], leadMs: 300, trailMs: 1000, speechDb: -24, noiseDb: -66, noiseWobbleDb: 0 },
  { name: "noisy-room", what: "Normal voice over a fan or street noise whose level wobbles near the energy threshold.", sentences: [{ words: SENTENCE_A, innerPauseMs: NATURAL_GAP }, { words: SENTENCE_B, innerPauseMs: NATURAL_GAP }], betweenMs: [900, 1200], leadMs: 300, trailMs: 1000, speechDb: -22, noiseDb: -41, noiseWobbleDb: 4 },
  { name: "soft-speaker", what: "A quiet voice (near the energy threshold) in a quiet room.", sentences: [{ words: SENTENCE_A, innerPauseMs: NATURAL_GAP }, { words: SENTENCE_B, innerPauseMs: NATURAL_GAP }], betweenMs: [900, 1200], leadMs: 300, trailMs: 1000, speechDb: -39, noiseDb: -66, noiseWobbleDb: 0 },
  { name: "hum-after-speech", what: "A 100 Hz hum switches on when the person stops speaking and stays on.", sentences: [{ words: SENTENCE_A, innerPauseMs: NATURAL_GAP }, { words: SENTENCE_B, innerPauseMs: NATURAL_GAP }], betweenMs: [900, 1200], leadMs: 300, trailMs: 1500, speechDb: -24, noiseDb: -66, noiseWobbleDb: 0, humAfterSpeech: { hz: 100, db: -37 } },
  { name: "short-pauses-in-sentence", what: "Pauses of 200 to 400 ms inside a sentence (must not cut) and one pause over the hangover (must cut).", sentences: [{ words: SENTENCE_A, innerPauseMs: [200, 400] }, { words: SENTENCE_B, innerPauseMs: [200, 400] }], betweenMs: [900, 1200], leadMs: 300, trailMs: 1000, speechDb: -24, noiseDb: -66, noiseWobbleDb: 0 },
];

const db = (level: number): number => 10 ** (level / 20);
const between = (rng: () => number, [low, high]: Range): number => low + Math.floor(rng() * (high - low + 1));

/** A soft speech-like burst: harmonics of `f0` with vibrato, a 4 to 5 Hz syllable modulation, short fades, scaled to the RMS `targetDb`. */
function wordSignal(rng: () => number, ms: number, targetDb: number): Float64Array {
  const count = Math.round(ms * SAMPLES_PER_MS);
  const f0 = 120 + rng() * 180;
  const syllableHz = 4 + rng();
  const phase = rng() * Math.PI * 2;
  const out = new Float64Array(count);
  let angle = 0;
  let sum = 0;
  const fade = Math.round(15 * SAMPLES_PER_MS);
  for (let i = 0; i < count; i++) {
    const t = i / SPEECH_SAMPLE_RATE;
    angle += (2 * Math.PI * f0 * (1 + 0.01 * Math.sin(2 * Math.PI * 5.5 * t))) / SPEECH_SAMPLE_RATE;
    let tone = 0;
    for (let k = 1; k <= 4; k++) tone += Math.sin(k * angle) / k;
    const envelope = 0.6 + 0.4 * Math.sin(2 * Math.PI * syllableHz * t + phase);
    const edge = Math.min(1, i / fade, (count - 1 - i) / fade);
    out[i] = tone * envelope * edge;
    sum += out[i]! * out[i]!;
  }
  const rms = Math.sqrt(sum / Math.max(1, count)) || 1;
  const gain = db(targetDb) / rms;
  for (let i = 0; i < count; i++) out[i]! *= gain;
  return out;
}

/** Low-passed white noise at RMS `noiseDb`, its level wobbling by `wobbleDb` at 0.7 Hz. */
function noiseSignal(rng: () => number, count: number, noiseDb: number, wobbleDb: number): Float64Array {
  const out = new Float64Array(count);
  let previous = 0;
  let sum = 0;
  for (let i = 0; i < count; i++) {
    previous = 0.6 * previous + 0.4 * (rng() * 2 - 1);
    out[i] = previous;
    sum += previous * previous;
  }
  const gain = db(noiseDb) / (Math.sqrt(sum / Math.max(1, count)) || 1);
  const phase = rng() * Math.PI * 2;
  for (let i = 0; i < count; i++) out[i]! *= gain * db(wobbleDb * Math.sin((2 * Math.PI * 0.7 * i) / SPEECH_SAMPLE_RATE + phase));
  return out;
}

/** The clip of a scenario for a seed. Deterministic: the same seed gives the same samples. */
export function generateClip(scenario: Scenario, seed: number): Clip {
  const rng = mulberry32(seed * 7919 + scenario.name.length);
  type Piece = { readonly signal: Float64Array | null; readonly samples: number };
  const pieces: Piece[] = [];
  const words: ClipWord[] = [];
  const pauses: ClipPause[] = [];
  let at = 0;
  const push = (piece: Piece): void => {
    pieces.push(piece);
    at += piece.samples;
  };
  push({ signal: null, samples: scenario.leadMs * SAMPLES_PER_MS });
  scenario.sentences.forEach((sentence, s) => {
    sentence.words.forEach((text, w) => {
      const ms = between(rng, [220, 420]);
      const signal = wordSignal(rng, ms, scenario.speechDb);
      words.push({ text, startMs: at / SAMPLES_PER_MS, endMs: (at + signal.length) / SAMPLES_PER_MS });
      push({ signal, samples: signal.length });
      const last = w === sentence.words.length - 1;
      const lastOfClip = last && s === scenario.sentences.length - 1;
      const ms2 = lastOfClip ? scenario.trailMs : last ? between(rng, scenario.betweenMs) : between(rng, sentence.innerPauseMs);
      pauses.push({ afterWord: words.length - 1, ms: ms2, mustCut: last });
      push({ signal: null, samples: ms2 * SAMPLES_PER_MS });
    });
  });
  const frames = Math.ceil(at / FRAME_SAMPLES);
  const total = frames * FRAME_SAMPLES;
  const mix = noiseSignal(rng, total, scenario.noiseDb, scenario.noiseWobbleDb);
  let cursor = 0;
  for (const piece of pieces) {
    if (piece.signal !== null) {
      for (let i = 0; i < piece.signal.length; i++) mix[cursor + i]! += piece.signal[i]!;
    }
    cursor += piece.samples;
  }
  const hum = scenario.humAfterSpeech;
  if (hum !== undefined) {
    const from = Math.round(words[words.length - 1]!.endMs * SAMPLES_PER_MS);
    const amplitude = db(hum.db) * Math.SQRT2;
    for (let i = from; i < total; i++) mix[i]! += amplitude * Math.sin((2 * Math.PI * hum.hz * i) / SPEECH_SAMPLE_RATE);
  }
  const samples = new Int16Array(total);
  for (let i = 0; i < total; i++) samples[i] = Math.max(-32768, Math.min(32767, Math.round(mix[i]! * 32768)));
  const expectedText = words.map((word) => word.text).join(" ");
  return { scenario: scenario.name, seed, samples, words, pauses, expectedText, expectedPhrases: pauses.filter((pause) => pause.mustCut).length };
}

export function clipFrames(clip: Clip): Int16Array[] {
  const frames: Int16Array[] = [];
  for (let at = 0; at < clip.samples.length; at += FRAME_SAMPLES) frames.push(clip.samples.subarray(at, at + FRAME_SAMPLES));
  return frames;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Metrics

/** Nearest rank: the smallest value with at least p percent of the values at or below it. `null` for no values. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

const wordsOf = (text: string): string[] => text.toLowerCase().split(/\s+/).filter((word) => word !== "");

/** Word error rate: word-level edit distance over the number of reference words (0 for an empty reference with an empty hypothesis, else the hypothesis length). */
export function wordErrorRate(reference: string, hypothesis: string): number {
  const ref = wordsOf(reference);
  const hyp = wordsOf(hypothesis);
  if (ref.length === 0) return hyp.length;
  let row = Array.from({ length: hyp.length + 1 }, (_, j) => j);
  for (let i = 1; i <= ref.length; i++) {
    const next = [i];
    for (let j = 1; j <= hyp.length; j++) {
      next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (ref[i - 1] === hyp[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[hyp.length]! / ref.length;
}

/**
 * False and missing cuts. `wordPhrase[i]` is the phrase (`phraseSeq`) that holds word i, or undefined when no phrase holds it.
 * A gap that must not cut is a false cut when both words are in phrases and the phrases differ. A gap that must cut is a missing cut when the two words are in the same
 * phrase; for the last gap (the silence at the end) it is missing when the last word's phrase was closed only by the flush at stop.
 */
export function countCuts(pauses: readonly ClipPause[], wordPhrase: readonly (number | undefined)[], flushedPhrases: ReadonlySet<number>): { readonly falseCuts: number; readonly missingCuts: number } {
  let falseCuts = 0;
  let missingCuts = 0;
  for (const pause of pauses) {
    const before = wordPhrase[pause.afterWord];
    const last = pause.afterWord === wordPhrase.length - 1;
    if (last) {
      if (pause.mustCut && before !== undefined && flushedPhrases.has(before)) missingCuts += 1;
      continue;
    }
    const after = wordPhrase[pause.afterWord + 1];
    if (pause.mustCut) {
      if (before !== undefined && before === after) missingCuts += 1;
    } else if (before !== undefined && after !== undefined && before !== after) {
      falseCuts += 1;
    }
  }
  return { falseCuts, missingCuts };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Runner

/** The stand-in latency of one decode: `baseMs + perAudioSecondMs * seconds of the phrase`. Defaults: a small local model on a laptop CPU (an assumption, not a measurement). */
export type LatencyModel = { readonly baseMs: number; readonly perAudioSecondMs: number };
export const DEFAULT_LATENCY: LatencyModel = { baseMs: 300, perAudioSecondMs: 150 };
/** The app's insert is not in the loop: `event_ms` is this fixed stand-in. */
export const DEFAULT_EVENT_MS = 0;

export type ReplayOptions = {
  /** Makes the detector (default `EnergyVad`; d1 plugs its adaptive one in here). */
  readonly vad?: () => Vad;
  /** The session option `vad` (d1): `adaptive` runs the adaptive detector with the steady-noise escape, as a session does. Default: the service default (energy). */
  readonly sessionVad?: SpeechVad;
  /** The session option `early` (d5). With `local: true` and `auto` the service speculates in short pauses. Default: the service default. */
  readonly early?: SpeechEarly;
  /** Whether the model address is local (d5): only a local session speculates. */
  readonly local?: boolean;
  readonly latency?: LatencyModel;
  readonly eventMs?: number;
};

/** Early transcription counts: decodes started before the phrase closed, those whose text was used, those thrown away. */
export type SpeculationCounts = { readonly started: number; readonly used: number; readonly discarded: number };

export type PhraseRow = {
  readonly phraseSeq: number;
  readonly flushed: boolean;
  /** Words of the script inside the phrase (a phrase of noise has 0). */
  readonly words: number;
  readonly closeMs: number;
  readonly queueMs: number;
  readonly decodeMs: number;
  readonly eventMs: number;
  readonly perceivedMs: number;
};

export type ReplayResult = {
  readonly frames: number;
  readonly phrases: readonly PhraseRow[];
  readonly transcript: string;
  readonly wer: number;
  readonly falseCuts: number;
  readonly missingCuts: number;
  readonly speculations: SpeculationCounts;
};

/** The offset (in samples, a multiple of the frame size) where `phrase` starts inside the clip, or -1. Samples match within 2 (the PCM16 and float round trip). */
function findOffset(clip: Int16Array, phrase: Float32Array): number {
  for (let at = 0; at + FRAME_SAMPLES <= clip.length; at += FRAME_SAMPLES) {
    let same = true;
    for (let i = 0; i < FRAME_SAMPLES && same; i++) same = Math.abs(clip[at + i]! - phrase[i]! * 32768) <= 2;
    if (same) return at;
  }
  return -1;
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** One clip through a real `SpeechService` with a fake clock (frame i is processed at (i+1) * 100 ms) and the stand-in transcribe. A decode does not delay later frames, so `queue_ms` is 0 here. */
export async function runReplay(clip: Clip, options: ReplayOptions = {}): Promise<ReplayResult> {
  const latency = options.latency ?? DEFAULT_LATENCY;
  const eventMs = options.eventMs ?? DEFAULT_EVENT_MS;
  const clock = { now: 0 };
  const timings: PhraseTiming[] = [];
  const wordPhrase: (number | undefined)[] = clip.words.map(() => undefined);
  // Every decode the service asks for (a speculative one too) with the stand-in's own virtual start and end: a speculative decode still running at the close ends later than the frame clock.
  type Call = { readonly startMs: number; readonly endMs: number; readonly words: readonly number[] };
  const calls: Call[] = [];
  const service = new SpeechService({
    now: () => clock.now,
    log: () => {},
    ...(options.vad === undefined ? {} : { vad: options.vad }),
    onPhraseTiming: (timing) => timings.push(timing),
    transcribe: async (wav) => {
      const phrase = decodeWav(wav);
      const offset = findOffset(clip.samples, phrase);
      if (offset < 0) throw new Error("the phrase is not in the clip");
      const inside: number[] = [];
      clip.words.forEach((word, index) => {
        const centre = ((word.startMs + word.endMs) / 2) * SAMPLES_PER_MS;
        if (centre >= offset && centre < offset + phrase.length) inside.push(index);
      });
      const startMs = clock.now;
      clock.now += latency.baseMs + (latency.perAudioSecondMs * phrase.length) / SPEECH_SAMPLE_RATE;
      calls.push({ startMs, endMs: clock.now, words: inside });
      return inside.map((index) => clip.words[index]!.text).join(" ");
    },
  });
  const started = service.start({
    run: 1,
    ...(options.sessionVad === undefined ? {} : { vad: options.sessionVad }),
    ...(options.early === undefined ? {} : { early: options.early }),
    ...(options.local === undefined ? {} : { local: options.local }),
  });
  const frames = clipFrames(clip);
  for (const [seq, frame] of frames.entries()) {
    clock.now = (seq + 1) * SPEECH_FRAME_MS;
    service.audio({ sessionId: started.sessionId, run: 1, seq, pcmB64: bytesToBase64(new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength)) });
    do await tick(); while (service.queued > 0);
  }
  clock.now = frames.length * SPEECH_FRAME_MS;
  await service.stop({ sessionId: started.sessionId, run: 1 });
  let transcript = "";
  for await (const item of service.follow({ sessionId: started.sessionId })) {
    if (item.event.kind === "final") transcript = item.event.text;
  }
  // A phrase is matched to the call that started where its decode started: a real decode starts at the close, a used speculation before it.
  const matched = new Set<Call>();
  let usedCount = 0;
  const phrases = timings.map((timing): PhraseRow => {
    const call = [...calls].reverse().find((item) => item.startMs === timing.decodeStartMs && !matched.has(item));
    if (call !== undefined) {
      matched.add(call);
      for (const index of call.words) wordPhrase[index] = timing.phraseSeq;
    }
    const early = call !== undefined && call.startMs < timing.closedMs;
    if (early) usedCount += 1;
    const decodeEndMs = Math.max(timing.decodeEndMs, call?.endMs ?? 0);
    return {
      phraseSeq: timing.phraseSeq,
      flushed: timing.flushed,
      words: call?.words.length ?? 0,
      closeMs: timing.closedMs - timing.speechEndMs,
      queueMs: Math.max(0, timing.decodeStartMs - timing.closedMs),
      decodeMs: decodeEndMs - timing.decodeStartMs,
      eventMs,
      perceivedMs: decodeEndMs - timing.speechEndMs + eventMs,
    };
  });
  const realCount = matched.size - usedCount;
  const speculations: SpeculationCounts = { started: calls.length - realCount, used: usedCount, discarded: calls.length - realCount - usedCount };
  const flushed = new Set(phrases.filter((row) => row.flushed).map((row) => row.phraseSeq));
  const cuts = countCuts(clip.pauses, wordPhrase, flushed);
  return { frames: frames.length, phrases, transcript, wer: wordErrorRate(clip.expectedText, transcript), ...cuts, speculations };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Baseline: all scenarios over seeds, JSON and report

export const CLOCKS = ["closeMs", "queueMs", "decodeMs", "eventMs", "perceivedMs"] as const;
export type Clock = (typeof CLOCKS)[number];
export const SEEDS: readonly number[] = Array.from({ length: 20 }, (_, i) => i + 1);

export type ScenarioSummary = {
  readonly phrases: number;
  readonly expectedPhrases: number;
  readonly clocks: Record<Clock, { readonly p50: number | null; readonly p95: number | null }>;
  readonly falseCuts: number;
  readonly missingCuts: number;
  readonly seedsWithCutErrors: number;
  readonly werMean: number;
  readonly werMax: number;
};
export type SeedRow = { readonly seed: number; readonly frames: number; readonly phrases: readonly PhraseRow[]; readonly transcript: string; readonly wer: number; readonly falseCuts: number; readonly missingCuts: number; readonly speculations?: SpeculationCounts };
export type Baseline = {
  readonly detector: string;
  readonly detectorParams: Record<string, number>;
  readonly seeds: readonly number[];
  readonly latencyModel: LatencyModel & { readonly eventMs: number };
  readonly scenarios: readonly { readonly name: string; readonly what: string; readonly rows: readonly SeedRow[]; readonly summary: ScenarioSummary }[];
};

const round = (value: number, digits = 4): number => Math.round(value * 10 ** digits) / 10 ** digits;

export function summarize(rows: readonly SeedRow[], expectedPhrases: number): ScenarioSummary {
  const spoken = rows.flatMap((row) => row.phrases.filter((phrase) => phrase.words > 0));
  const clocks = Object.fromEntries(CLOCKS.map((clock) => {
    const values = spoken.map((phrase) => phrase[clock]);
    return [clock, { p50: percentile(values, 50), p95: percentile(values, 95) }];
  })) as ScenarioSummary["clocks"];
  const wers = rows.map((row) => row.wer);
  return {
    phrases: rows.reduce((total, row) => total + row.phrases.length, 0),
    expectedPhrases: expectedPhrases * rows.length,
    clocks,
    falseCuts: rows.reduce((total, row) => total + row.falseCuts, 0),
    missingCuts: rows.reduce((total, row) => total + row.missingCuts, 0),
    seedsWithCutErrors: rows.filter((row) => row.falseCuts + row.missingCuts > 0).length,
    werMean: round(wers.reduce((total, value) => total + value, 0) / Math.max(1, wers.length)),
    werMax: round(Math.max(0, ...wers)),
  };
}

export async function buildBaseline(options: ReplayOptions & { readonly detector?: string; readonly detectorParams?: Record<string, number>; readonly seeds?: readonly number[] } = {}): Promise<Baseline> {
  const seeds = options.seeds ?? SEEDS;
  const latency = options.latency ?? DEFAULT_LATENCY;
  const scenarios: Baseline["scenarios"][number][] = [];
  for (const scenario of SCENARIOS) {
    const rows: SeedRow[] = [];
    let expectedPhrases = 0;
    for (const seed of seeds) {
      const clip = generateClip(scenario, seed);
      expectedPhrases = clip.expectedPhrases;
      const result = await runReplay(clip, options);
      rows.push({ seed, frames: result.frames, phrases: result.phrases, transcript: result.transcript, wer: round(result.wer), falseCuts: result.falseCuts, missingCuts: result.missingCuts, ...(options.early === undefined ? {} : { speculations: result.speculations }) });
    }
    scenarios.push({ name: scenario.name, what: scenario.what, rows, summary: summarize(rows, expectedPhrases) });
  }
  return {
    detector: options.detector ?? "EnergyVad",
    detectorParams: options.detectorParams ?? { threshold: 0.01, hangoverMs: DEFAULT_VAD_CUTTER.hangoverFrames * SPEECH_FRAME_MS, minSpeechFrames: DEFAULT_VAD_CUTTER.minSpeechFrames, preRollFrames: DEFAULT_VAD_CUTTER.preRollFrames },
    seeds,
    latencyModel: { ...latency, eventMs: options.eventMs ?? DEFAULT_EVENT_MS },
    scenarios,
  };
}

const cell = (value: number | null): string => (value === null ? "n/a" : String(round(value, 0)));

/** The report, rendered from the data only. */
export function renderReport(data: Baseline): string {
  const lines: string[] = [];
  const params = Object.entries(data.detectorParams).map(([key, value]) => `${key} ${value}`).join(", ");
  lines.push(
    "Status: Measured (synthetic clips, stand-in latency): baseline of dictation speed and cut quality with `EnergyVad`, before steps d1 to d7 of the [faster dictation plan](../2026-12-17-faster-dictation-plan.md). No real-engine run and no `event_ms` from the app yet.",
    "",
    "# Dictation speed baseline: EnergyVad",
    "",
    "Rendered by `bun scripts/SpeechReplay.ts` from [the raw data](data/2026-12-17-dictation-speed-baseline.json). Do not edit by hand.",
    "",
    "## Method",
    "",
    `- Clips are generated in code from a seed (no recorded audio): each word is a soft speech-like burst (120 to 300 Hz tone with four harmonics, vibrato, a 4 to 5 Hz syllable modulation), over a noise floor. Scenario \`hum-after-speech\` adds a 100 Hz hum from the end of the last word. Every clip has a script: words with start and end, the gaps and whether each gap must cut.`,
    `- The frames (100 ms of PCM16, 16 kHz) go through the real \`SpeechService\` (start, audio, stop, follow) with a fake clock: frame i is processed at (i+1) x 100 ms. The stand-in \`transcribe\` finds the phrase in the clip by comparing samples at frame offsets, returns the script words whose centre lies inside it, and advances the clock by its latency: ${data.latencyModel.baseMs} ms + ${data.latencyModel.perAudioSecondMs} ms per second of phrase audio (an assumption for a small local model, not a measurement). A decode does not delay later frames, so \`queue_ms\` is 0 by construction.`,
    `- Clocks come from the host's \`onPhraseTiming\` hook (plan, section 4.1): \`close_ms\` = speech end to phrase closed; \`queue_ms\` = closed to decode start; \`decode_ms\` = decode start to text; \`event_ms\` = fixed stand-in ${data.latencyModel.eventMs} ms (the app is not in the loop); \`perceived_ms\` = speech end to text, plus \`event_ms\`. Clocks are taken over phrases that hold at least one word of the script, all seeds pooled, nearest-rank percentiles.`,
    `- Detector: ${data.detector} (${params}). Seeds: ${data.seeds[0]} to ${data.seeds[data.seeds.length - 1]} (${data.seeds.length}).`,
    "- A false cut: a gap inside a sentence that the script says must not cut, but the two words are in different phrases. A missing cut: a gap the script says must cut (between sentences, and the silence at the end of the clip) where the phrase did not close there (for the end: it closed only by the flush at stop). WER: word-level edit distance of the joined text against the script, mean and maximum over seeds.",
    "",
    "## Results (milliseconds)",
    "",
  );
  for (const scenario of data.scenarios) {
    const s = scenario.summary;
    lines.push(`### ${scenario.name}`, "", scenario.what, "", "| Clock | p50 | p95 |", "|---|---|---|");
    for (const clock of CLOCKS) {
      lines.push(`| ${clock.replace("Ms", "_ms").replace(/([A-Z])/g, (letter) => `_${letter.toLowerCase()}`).replace("__", "_")} | ${cell(s.clocks[clock].p50)} | ${cell(s.clocks[clock].p95)} |`);
    }
    lines.push("", `Phrases: ${s.phrases} (expected ${s.expectedPhrases}). False cuts: ${s.falseCuts}. Missing cuts: ${s.missingCuts}. Seeds with a cut error: ${s.seedsWithCutErrors} of ${scenario.rows.length}. WER: mean ${s.werMean}, max ${s.werMax}.`, "");
  }
  lines.push("## Findings", "");
  for (const scenario of data.scenarios) {
    const s = scenario.summary;
    if (s.falseCuts + s.missingCuts === 0 && s.werMax === 0) {
      lines.push(`- ${scenario.name}: no cut error and WER 0 in all ${scenario.rows.length} seeds.`);
    } else {
      lines.push(`- ${scenario.name}: ${s.falseCuts} false cuts and ${s.missingCuts} missing cuts (${s.seedsWithCutErrors} of ${scenario.rows.length} seeds), WER mean ${s.werMean} and max ${s.werMax}, ${s.phrases} phrases for ${s.expectedPhrases} expected.`);
    }
  }
  lines.push(
    "",
    "## Limits",
    "",
    "- The clips are synthetic. They test the cutter and the clocks, not speech: a real voice, room and microphone differ, and the word accuracy here only tells whether the cuts kept the words, not how a real engine hears them.",
    "- The latency is a stand-in model, equal for all scenarios, with no first-load time and no queue. The numbers show how cut timing and the stand-in add up; they are not engine speed.",
    "- `event_ms` is a constant: the app (the composer insert) is not in this loop. `perceived_ms` is therefore the host part only.",
    "- No real-engine run is part of this baseline. Steps d1 to d7 compare against these numbers; the real-engine run is a pending live gate (see the speed report).",
    "",
  );
  return lines.join("\n");
}

export const BASELINE_JSON = "docs/specs/reports/data/2026-12-17-dictation-speed-baseline.json";
export const BASELINE_REPORT = "docs/specs/reports/2026-12-17-dictation-speed-baseline.md";

export async function writeBaseline(root: string): Promise<void> {
  const started = Date.now();
  const data = await buildBaseline();
  mkdirSync(dirname(join(root, BASELINE_JSON)), { recursive: true });
  writeFileSync(join(root, BASELINE_JSON), `${JSON.stringify(data, null, 2)}\n`);
  writeFileSync(join(root, BASELINE_REPORT), renderReport(data));
  console.log(`speech replay: ${data.scenarios.length} scenarios x ${data.seeds.length} seeds in ${((Date.now() - started) / 1000).toFixed(1)} s -> ${BASELINE_JSON}, ${BASELINE_REPORT}`);
}

export const ADAPTIVE_JSON = "docs/specs/reports/data/2026-12-17-dictation-vad-adaptive.json";
export const ADAPTIVE_REPORT = "docs/specs/reports/2026-12-17-dictation-vad-adaptive.md";

export type AdaptiveComparison = { readonly energy: Baseline; readonly adaptive: Baseline };

/** The same clips and seeds through both detectors (`--vad adaptive`). */
export async function buildAdaptiveComparison(seeds: readonly number[] = SEEDS): Promise<AdaptiveComparison> {
  const energy = await buildBaseline({ seeds });
  const adaptive = await buildBaseline({
    seeds,
    sessionVad: SpeechVad.Adaptive,
    detector: "AdaptiveEnergyVad + noise escape",
    detectorParams: { ...DEFAULT_ADAPTIVE_VAD, escapeFrames: DEFAULT_NOISE_ESCAPE.frames, escapeSpreadDb: DEFAULT_NOISE_ESCAPE.maxLevelSpreadDb, hangoverMs: DEFAULT_VAD_CUTTER.hangoverFrames * SPEECH_FRAME_MS },
  });
  return { energy, adaptive };
}

/** The comparison report, rendered from the data only. */
export function renderAdaptiveReport(data: AdaptiveComparison): string {
  const lines: string[] = [
    "Status: Measured (synthetic clips, stand-in latency): `EnergyVad` against `AdaptiveEnergyVad` with the steady-noise escape, same clips and seeds as the [baseline](2026-12-17-dictation-speed-baseline.md), step d1 of the [faster dictation plan](../2026-12-17-faster-dictation-plan.md). The default detector stays `energy`.",
    "",
    "# Dictation detector: adaptive against energy",
    "",
    "Rendered by `bun scripts/SpeechReplay.ts --vad adaptive` from [the raw data](data/2026-12-17-dictation-vad-adaptive.json). Do not edit by hand. Method, clocks and limits are those of the baseline report; the adaptive run starts its sessions with the session option `vad` set to `adaptive`.",
    "",
    `- Energy: ${data.energy.detector}. Adaptive: ${data.adaptive.detector} (${Object.entries(data.adaptive.detectorParams).map(([key, value]) => `${key} ${value}`).join(", ")}). Seeds: ${data.energy.seeds.length}.`,
    "",
    "## Results",
    "",
    "| Scenario | Detector | False cuts | Missing cuts | Seeds with a cut error | WER mean | close_ms p50 | close_ms p95 | perceived_ms p50 | perceived_ms p95 |",
    "|---|---|---|---|---|---|---|---|---|---|",
  ];
  data.energy.scenarios.forEach((scenario, index) => {
    const adaptive = data.adaptive.scenarios[index]!;
    for (const [label, row] of [["energy", scenario], ["adaptive", adaptive]] as const) {
      const s = row.summary;
      lines.push(`| ${scenario.name} | ${label} | ${s.falseCuts} | ${s.missingCuts} | ${s.seedsWithCutErrors} of ${row.rows.length} | ${s.werMean} | ${cell(s.clocks.closeMs.p50)} | ${cell(s.clocks.closeMs.p95)} | ${cell(s.clocks.perceivedMs.p50)} | ${cell(s.clocks.perceivedMs.p95)} |`);
    }
  });
  lines.push("", "## Findings", "");
  data.energy.scenarios.forEach((scenario, index) => {
    const a = data.adaptive.scenarios[index]!.summary;
    const e = scenario.summary;
    const better = a.falseCuts + a.missingCuts < e.falseCuts + e.missingCuts;
    const same = a.falseCuts + a.missingCuts === e.falseCuts + e.missingCuts;
    lines.push(`- ${scenario.name}: cut errors ${e.falseCuts + e.missingCuts} (energy) against ${a.falseCuts + a.missingCuts} (adaptive): ${better ? "adaptive is better" : same ? "no difference" : "adaptive is worse"}; WER mean ${e.werMean} against ${a.werMean}.`);
  });
  lines.push(
    "",
    "## Decision",
    "",
    "The default stays `energy` (setting `dictation.vad`, session option `vad`). The numbers above are synthetic; the final report applies the rule of the plan with early `auto`, and a real-microphone run is a pending live gate.",
    "",
  );
  return lines.join("\n");
}

export async function writeAdaptiveComparison(root: string): Promise<void> {
  const started = Date.now();
  const data = await buildAdaptiveComparison();
  mkdirSync(dirname(join(root, ADAPTIVE_JSON)), { recursive: true });
  writeFileSync(join(root, ADAPTIVE_JSON), `${JSON.stringify(data, null, 2)}\n`);
  writeFileSync(join(root, ADAPTIVE_REPORT), renderAdaptiveReport(data));
  console.log(`speech replay (adaptive): ${data.energy.scenarios.length} scenarios x ${data.energy.seeds.length} seeds in ${((Date.now() - started) / 1000).toFixed(1)} s -> ${ADAPTIVE_JSON}, ${ADAPTIVE_REPORT}`);
}

export const EARLY_JSON = "docs/specs/reports/data/2026-12-17-dictation-early.json";
export const EARLY_REPORT = "docs/specs/reports/2026-12-17-dictation-early.md";

export type EarlyArm = {
  readonly early: SpeechEarly;
  readonly local: boolean;
  readonly baseline: Baseline;
  /** Per scenario, pooled over seeds: perceived_ms mean over phrases that hold a word, and the speculation counts. */
  readonly scenarios: readonly { readonly name: string; readonly perceivedMean: number | null; readonly speculations: SpeculationCounts }[];
};
export type EarlyComparison = { readonly off: EarlyArm; readonly auto: EarlyArm };

async function buildEarlyArm(early: SpeechEarly, local: boolean, seeds: readonly number[]): Promise<EarlyArm> {
  const baseline = await buildBaseline({ seeds, early, local, detector: `EnergyVad, session early ${early}, local ${local}` });
  const scenarios = baseline.scenarios.map((scenario) => {
    const values = scenario.rows.flatMap((row) => row.phrases.filter((phrase) => phrase.words > 0).map((phrase) => phrase.perceivedMs));
    const speculations = scenario.rows.reduce<SpeculationCounts>(
      (total, row) => ({ started: total.started + (row.speculations?.started ?? 0), used: total.used + (row.speculations?.used ?? 0), discarded: total.discarded + (row.speculations?.discarded ?? 0) }),
      { started: 0, used: 0, discarded: 0 },
    );
    return { name: scenario.name, perceivedMean: values.length === 0 ? null : round(values.reduce((total, value) => total + value, 0) / values.length, 1), speculations };
  });
  return { early, local, baseline, scenarios };
}

/** The same clips and seeds with early transcription off and with `auto` on a local address (`--early`). */
export async function buildEarlyComparison(seeds: readonly number[] = SEEDS): Promise<EarlyComparison> {
  return { off: await buildEarlyArm(SpeechEarly.Off, true, seeds), auto: await buildEarlyArm(SpeechEarly.Auto, true, seeds) };
}

/** The early report, rendered from the data only. */
export function renderEarlyReport(data: EarlyComparison): string {
  const lines: string[] = [
    "Status: Measured (synthetic clips, stand-in latency): early transcription off against `auto` on a local address, same clips and seeds as the [baseline](2026-12-17-dictation-speed-baseline.md), step d5 of the [faster dictation plan](../2026-12-17-faster-dictation-plan.md)..",
    "",
    "# Dictation early transcription: off against auto",
    "",
    "Rendered by `bun scripts/SpeechReplay.ts --early` from [the raw data](data/2026-12-17-dictation-early.json). Do not edit by hand. Method, clocks and limits are those of the baseline report; both runs use `EnergyVad` and start the session with `local` true; the first run sets the session option `early` to `off`, the second to `auto`.",
    "",
    `- The numbers are synthetic: the decode time is the stand-in ${data.off.baseline.latencyModel.baseMs} ms + ${data.off.baseline.latencyModel.perAudioSecondMs} ms per second of phrase audio, so a speculative decode that ran during the hangover saves real time in proportion to the phrase length..`,
    "- Expected gain: at most hangover minus the early delay (600 ms - 250 ms), about 350 ms per phrase, and only when the person stays quiet. The decode is also hidden only as far as it ends before the hangover does.",
    `- Seeds: ${data.off.baseline.seeds.length}. A speculation is started when 250 ms of quiet follow speech inside an open phrase. Used: its text became the phrase text. Discarded: the person spoke again, or its text was not for the closed phrase.`,
    "",
    "## Results (milliseconds, phrases that hold a word, seeds pooled)",
    "",
    "| Scenario | Early | perceived_ms p50 | perceived_ms p95 | perceived_ms mean | decode_ms p50 | Started | Used | Discarded | Phrases | WER mean | False cuts | Missing cuts |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  data.off.baseline.scenarios.forEach((scenario, index) => {
    for (const arm of [data.off, data.auto]) {
      const row = arm.baseline.scenarios[index]!;
      const s = row.summary;
      const extra = arm.scenarios[index]!;
      lines.push(`| ${scenario.name} | ${arm.early} | ${cell(s.clocks.perceivedMs.p50)} | ${cell(s.clocks.perceivedMs.p95)} | ${extra.perceivedMean === null ? "n/a" : extra.perceivedMean} | ${cell(s.clocks.decodeMs.p50)} | ${extra.speculations.started} | ${extra.speculations.used} | ${extra.speculations.discarded} | ${s.phrases} | ${s.werMean} | ${s.falseCuts} | ${s.missingCuts} |`);
    }
  });
  lines.push("", "## Findings", "");
  data.off.baseline.scenarios.forEach((scenario, index) => {
    const off = scenario.summary;
    const auto = data.auto.baseline.scenarios[index]!.summary;
    const gain = (off.clocks.perceivedMs.p50 ?? 0) - (auto.clocks.perceivedMs.p50 ?? 0);
    const same = off.werMean === auto.werMean && off.falseCuts === auto.falseCuts && off.missingCuts === auto.missingCuts && off.phrases === auto.phrases;
    const counts = data.auto.scenarios[index]!.speculations;
    lines.push(`- ${scenario.name}: perceived_ms p50 ${cell(off.clocks.perceivedMs.p50)} (off) against ${cell(auto.clocks.perceivedMs.p50)} (auto), ${gain} ms sooner; ${counts.started} speculations started, ${counts.used} used, ${counts.discarded} discarded; text, phrases and cuts ${same ? "unchanged" : "CHANGED"}.`);
  });
  lines.push(
    "",
    "## Limits",
    "",
    "- Synthetic clips and a stand-in decode time. The fake clock does not model the engine's one-decode-at-a-time chain: the engine worker has no abort, so on a real machine a discarded speculation can delay the next real decode. The caps (phrase up to 8 s, one decode in flight, local addresses only) bound that cost; its size is a pending live gate (real engine).",
    "- A remote address never speculates, so this report has no remote arm.",
    "",
  );
  return lines.join("\n");
}

export async function writeEarlyComparison(root: string): Promise<void> {
  const started = Date.now();
  const data = await buildEarlyComparison();
  mkdirSync(dirname(join(root, EARLY_JSON)), { recursive: true });
  writeFileSync(join(root, EARLY_JSON), `${JSON.stringify(data, null, 2)}\n`);
  writeFileSync(join(root, EARLY_REPORT), renderEarlyReport(data));
  console.log(`speech replay (early): ${data.off.baseline.scenarios.length} scenarios x ${data.off.baseline.seeds.length} seeds x 2 in ${((Date.now() - started) / 1000).toFixed(1)} s -> ${EARLY_JSON}, ${EARLY_REPORT}`);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Final report (`--final`): before (EnergyVad, early off) against the final configuration (early auto, local), with energy and adaptive

export const FINAL_JSON = "docs/specs/reports/data/2026-12-17-dictation-speed-report.json";
export const FINAL_REPORT = "docs/specs/reports/2026-12-17-dictation-speed-report.md";

export type FinalComparison = { readonly before: Baseline; readonly energy: Baseline; readonly adaptive: Baseline };

/** Before: EnergyVad, early off. After: early `auto` on a local address, with `energy` and with `adaptive`. */
export async function buildFinalComparison(seeds: readonly number[] = SEEDS): Promise<FinalComparison> {
  const before = await buildBaseline({ seeds, detector: "EnergyVad, early off" });
  const energy = await buildBaseline({ seeds, early: SpeechEarly.Auto, local: true, detector: "EnergyVad, early auto, local" });
  const adaptive = await buildBaseline({
    seeds,
    early: SpeechEarly.Auto,
    local: true,
    sessionVad: SpeechVad.Adaptive,
    detector: "AdaptiveEnergyVad + noise escape, early auto, local",
    detectorParams: { ...DEFAULT_ADAPTIVE_VAD, escapeFrames: DEFAULT_NOISE_ESCAPE.frames, escapeSpreadDb: DEFAULT_NOISE_ESCAPE.maxLevelSpreadDb, hangoverMs: DEFAULT_VAD_CUTTER.hangoverFrames * SPEECH_FRAME_MS },
  });
  return { before, energy, adaptive };
}

/** Plan section 8, for one scenario: no more false cuts, no more missing cuts, WER mean not worse, perceived_ms p95 not worse. */
export function adaptiveRuleMet(energy: ScenarioSummary, adaptive: ScenarioSummary): boolean {
  return adaptive.falseCuts <= energy.falseCuts && adaptive.missingCuts <= energy.missingCuts && adaptive.werMean <= energy.werMean && (adaptive.clocks.perceivedMs.p95 ?? 0) <= (energy.clocks.perceivedMs.p95 ?? 0);
}

/** Adaptive becomes the default only if the rule is met in every scenario. */
export function adaptiveWins(data: FinalComparison): boolean {
  return data.energy.scenarios.every((scenario, index) => adaptiveRuleMet(scenario.summary, data.adaptive.scenarios[index]!.summary));
}

/** The final report, rendered from the data only. */
export function renderFinalReport(data: FinalComparison): string {
  const wins = adaptiveWins(data);
  const lines: string[] = [
    `Status: Measured (synthetic clips, stand-in latency; live gates pending): before and after of the [faster dictation plan](../2026-12-17-faster-dictation-plan.md), steps d0 to d7. The default detector ${wins ? "becomes `adaptive`" : "stays `energy`"} by the rule of plan section 8.`,
    "",
    "# Dictation speed: before and after",
    "",
    "Rendered by `bun scripts/SpeechReplay.ts --final` from [the raw data](data/2026-12-17-dictation-speed-report.json). Do not edit by hand.",
    "",
    "## Method",
    "",
    `- Synthetic clips generated in code (speech-like tone bursts over a noise floor, a hum in one scenario), ${data.before.seeds.length} seeds per scenario, through the real \`SpeechService\` with a fake clock and a stand-in decode time of ${data.before.latencyModel.baseMs} ms + ${data.before.latencyModel.perAudioSecondMs} ms per second of phrase audio, event time ${data.before.latencyModel.eventMs} ms. Clocks, WER and cut counts are those of the [baseline](2026-12-17-dictation-speed-baseline.md).`,
    "- Before: `EnergyVad`, early transcription off. After: early `auto` on a local address, with `energy` and with `adaptive` (settings `dictation.early`, `dictation.vad`).",
    "- Text appears in the composer while the person speaks (setting `dictation.live_text`) and the phrase being spoken shows as a pending pill (event `partial`). Both are app behaviour and are not measured by this replay; they need the live gates below.",
    "",
    "## Results (milliseconds, phrases that hold a word)",
    "",
    "| Scenario | Configuration | perceived_ms p50 | perceived_ms p95 | False cuts | Missing cuts | WER mean |",
    "|---|---|---|---|---|---|---|",
  ];
  data.before.scenarios.forEach((scenario, index) => {
    for (const [label, row] of [["before (energy, early off)", scenario], ["after (energy, early auto)", data.energy.scenarios[index]!], ["after (adaptive, early auto)", data.adaptive.scenarios[index]!]] as const) {
      const s = row.summary;
      lines.push(`| ${scenario.name} | ${label} | ${cell(s.clocks.perceivedMs.p50)} | ${cell(s.clocks.perceivedMs.p95)} | ${s.falseCuts} | ${s.missingCuts} | ${s.werMean} |`);
    }
  });
  lines.push("", "## Gain per scenario (perceived_ms p50, before against after with energy)", "");
  data.before.scenarios.forEach((scenario, index) => {
    const b = scenario.summary.clocks.perceivedMs.p50;
    const a = data.energy.scenarios[index]!.summary.clocks.perceivedMs.p50;
    lines.push(`- ${scenario.name}: ${cell(b)} to ${cell(a)} (${b === null || a === null ? "n/a" : round(b - a, 0)} ms sooner).`);
  });
  lines.push("", "## Defaults decision", "", "Rule (plan section 8): adaptive becomes the default only if it has no more false cuts and no more missing cuts than energy, WER mean is not worse, and perceived_ms p95 is not worse, in every scenario. Both arms use early `auto`.", "");
  data.energy.scenarios.forEach((scenario, index) => {
    const e = scenario.summary;
    const a = data.adaptive.scenarios[index]!.summary;
    lines.push(`- ${scenario.name}: false cuts ${e.falseCuts} (energy) against ${a.falseCuts} (adaptive); missing cuts ${e.missingCuts} against ${a.missingCuts}; WER mean ${e.werMean} against ${a.werMean}; perceived_ms p95 ${cell(e.clocks.perceivedMs.p95)} against ${cell(a.clocks.perceivedMs.p95)}: ${adaptiveRuleMet(e, a) ? "rule met" : "rule not met"}.`);
  });
  lines.push(
    "",
    wins ? "Result: the rule is met in every scenario, so `dictation.vad` defaults to `adaptive`." : "Result: the rule is not met in every scenario, so `dictation.vad` stays `energy` (`adaptive` is a setting).",
    "",
    "## Other defaults",
    "",
    "- `dictation.live_text` is on by default: cancel keeps text already inserted, the interim text is a pending pill outside the draft, and the setting turns it off.",
    "- `dictation.early` is `auto`: it speculates only on a local address, capped (phrase up to 8 s, one decode in flight), with no abort message to the engine worker. The text and the phrases are those of early off (see the [early report](2026-12-17-dictation-early.md)).",
    "",
    "## Pending live gates (not run by this report)",
    "",
    "- Real microphone and real room noise (adaptive against energy).",
    "- Live WebView2 run of the composer (live insertion, pending pill, cancel), done by the orchestrator.",
    "- Real-engine early and partial run: the cost of a discarded speculation on the one-decode-at-a-time engine.",
    "- Compiled sidecar run (bundle safety of the warm start and the engine worker).",
    "- macOS and Linux.",
    "",
  );
  return lines.join("\n");
}

export async function writeFinalComparison(root: string): Promise<void> {
  const started = Date.now();
  const data = await buildFinalComparison();
  mkdirSync(dirname(join(root, FINAL_JSON)), { recursive: true });
  writeFileSync(join(root, FINAL_JSON), `${JSON.stringify(data, null, 2)}\n`);
  const report = renderFinalReport(data);
  writeFileSync(join(root, FINAL_REPORT), report);
  console.log(report);
  console.log(`speech replay (final): ${data.before.scenarios.length} scenarios x ${data.before.seeds.length} seeds x 3 in ${((Date.now() - started) / 1000).toFixed(1)} s -> ${FINAL_JSON}, ${FINAL_REPORT}`);
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const at = process.argv.indexOf("--vad");
  if (process.argv.includes("--final")) {
    await writeFinalComparison(root);
  } else if (process.argv.includes("--early")) {
    await writeEarlyComparison(root);
  } else if (at >= 0 && process.argv[at + 1] === SpeechVad.Adaptive) {
    await writeAdaptiveComparison(root);
  } else {
    await writeBaseline(root);
  }
}

export { EnergyVad };

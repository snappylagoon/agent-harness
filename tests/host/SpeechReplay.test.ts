import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { SpeechEarly } from "@agent-harness/core/Speech";
import { EnergyVad } from "@agent-harness/host/speech/Vad";

import { FINAL_JSON, FINAL_REPORT, adaptiveRuleMet, buildFinalComparison, renderFinalReport, ADAPTIVE_JSON, ADAPTIVE_REPORT, BASELINE_JSON, BASELINE_REPORT, EARLY_JSON, EARLY_REPORT, buildEarlyComparison, renderEarlyReport, FRAME_SAMPLES, SCENARIOS, buildAdaptiveComparison, buildBaseline, renderAdaptiveReport, clipFrames, countCuts, generateClip, percentile, renderReport, runReplay, wordErrorRate } from "../../scripts/SpeechReplay";
import type { ClipPause } from "../../scripts/SpeechReplay";

// The offline replay of dictation (scripts/SpeechReplay.ts): generated clips, metrics and the six clocks with the real SpeechService and a fake clock.

const scenario = (name: string) => SCENARIOS.find((item) => item.name === name)!;
const quiet = scenario("quiet-room");

describe("SpeechReplay clip generator", () => {
  test("the same seed gives the same samples, another seed other samples", () => {
    expect(generateClip(quiet, 3).samples).toEqual(generateClip(quiet, 3).samples);
    expect(generateClip(quiet, 3).samples).not.toEqual(generateClip(quiet, 4).samples);
  });

  test.each(SCENARIOS.map((item) => [item.name, item.sentences.length] as const))("%s: expected phrases and a whole number of frames", (name, sentences) => {
    const clip = generateClip(scenario(name), 1);
    expect(clip.expectedPhrases).toBe(sentences);
    expect(clip.words.length).toBe(10);
    expect(clip.samples.length % FRAME_SAMPLES).toBe(0);
    expect(clipFrames(clip).length).toBe(clip.samples.length / FRAME_SAMPLES);
  });
});

describe("SpeechReplay metrics", () => {
  test.each([
    ["identical", "a b c", "a b c", 0],
    ["substitution", "a b c", "a x c", 1 / 3],
    ["deletion", "a b c d", "a b d", 1 / 4],
    ["insertion", "a b", "a x b", 1 / 2],
    ["case is ignored", "A b", "a B", 0],
  ])("WER %s", (_name, reference, hypothesis, expected) => {
    expect(wordErrorRate(reference, hypothesis)).toBeCloseTo(expected, 10);
  });

  test.each([
    [[4, 1, 3, 2], 50, 2],
    [[4, 1, 3, 2], 95, 4],
    [[7], 50, 7],
    [Array.from({ length: 20 }, (_, i) => i + 1), 95, 19],
    [[], 50, null],
  ])("percentile %j p%d = %j", (values, p, expected) => {
    expect(percentile(values, p)).toBe(expected);
  });

  const pauses: ClipPause[] = [
    { afterWord: 0, ms: 100, mustCut: false },
    { afterWord: 1, ms: 900, mustCut: true },
    { afterWord: 2, ms: 1000, mustCut: true },
  ];
  test.each([
    ["all as scripted", [1, 1, 2] as (number | undefined)[], [], { falseCuts: 0, missingCuts: 0 }],
    ["a cut inside a sentence", [1, 2, 3], [], { falseCuts: 1, missingCuts: 0 }],
    ["no cut between sentences", [1, 1, 1], [], { falseCuts: 0, missingCuts: 1 }],
    ["the last phrase closed only by the flush", [1, 1, 2], [2], { falseCuts: 0, missingCuts: 1 }],
    ["a dropped word is not a cut", [1, undefined, 2], [], { falseCuts: 0, missingCuts: 0 }],
  ])("cuts: %s", (_name, wordPhrase, flushed, expected) => {
    expect(countCuts(pauses, wordPhrase, new Set(flushed))).toEqual(expected);
  });
});

describe("SpeechReplay runner", () => {
  test("quiet-room with EnergyVad: two phrases, the script text, WER 0", async () => {
    const clip = generateClip(quiet, 1);
    const result = await runReplay(clip, { vad: () => new EnergyVad() });
    expect(result.phrases.map((row) => row.words)).toEqual([5, 5]);
    expect(result.transcript).toBe(clip.expectedText);
    expect(result).toMatchObject({ wer: 0, falseCuts: 0, missingCuts: 0 });
  });

  test("the six clocks with a fixed latency: hangover 600, no queue, decode 300, perceived 900 + event", async () => {
    const result = await runReplay(generateClip(quiet, 1), { latency: { baseMs: 300, perAudioSecondMs: 0 }, eventMs: 50 });
    const [first] = result.phrases;
    expect(first).toMatchObject({ flushed: false, closeMs: 600, queueMs: 0, decodeMs: 300, eventMs: 50, perceivedMs: 950 });
  });

  test("hum after speech: the last phrase closes only at stop (a missing cut)", async () => {
    const result = await runReplay(generateClip(scenario("hum-after-speech"), 1));
    expect(result.phrases.at(-1)?.flushed).toBe(true);
    expect(result.missingCuts).toBe(1);
  });
});

describe("SpeechReplay baseline", () => {
  test("a fresh run reproduces the committed JSON and report", async () => {
    const root = join(import.meta.dir, "..", "..");
    const fresh = await buildBaseline();
    expect(JSON.parse(readFileSync(join(root, BASELINE_JSON), "utf8"))).toEqual(JSON.parse(JSON.stringify(fresh)));
    expect(readFileSync(join(root, BASELINE_REPORT), "utf8")).toBe(renderReport(fresh));
  });
});

describe("SpeechReplay adaptive comparison", () => {
  test("a fresh run reproduces the committed adaptive JSON and report", async () => {
    const root = join(import.meta.dir, "..", "..");
    const fresh = await buildAdaptiveComparison();
    expect(JSON.parse(readFileSync(join(root, ADAPTIVE_JSON), "utf8"))).toEqual(JSON.parse(JSON.stringify(fresh)));
    expect(readFileSync(join(root, ADAPTIVE_REPORT), "utf8")).toBe(renderAdaptiveReport(fresh));
  }, 60_000);

  test("a fresh run reproduces the committed early JSON and report", async () => {
    const root = join(import.meta.dir, "..", "..");
    const fresh = await buildEarlyComparison();
    expect(JSON.parse(readFileSync(join(root, EARLY_JSON), "utf8"))).toEqual(JSON.parse(JSON.stringify(fresh)));
    expect(readFileSync(join(root, EARLY_REPORT), "utf8")).toBe(renderEarlyReport(fresh));
  }, 90_000);
});

describe("SpeechReplay early transcription", () => {
  const seeds = [1, 2, 3];
  test("early auto keeps the text and the phrases of early off, and is sooner after a quiet pause", async () => {
    const off = await buildBaseline({ seeds, early: SpeechEarly.Off, local: true });
    const auto = await buildBaseline({ seeds, early: SpeechEarly.Auto, local: true });
    off.scenarios.forEach((row, index) => {
      expect(auto.scenarios[index]!.rows.map((item) => item.transcript)).toEqual(row.rows.map((item) => item.transcript));
      expect(auto.scenarios[index]!.summary.phrases).toBe(row.summary.phrases);
    });
    const p50 = (data: typeof off) => data.scenarios.find((row) => row.name === "quiet-room")!.summary.clocks.perceivedMs.p50!;
    expect(p50(auto)).toBeLessThan(p50(off));
    expect(auto.scenarios.every((row) => row.rows.every((item) => item.speculations !== undefined))).toBe(true);
  }, 60_000);
});

describe("SpeechReplay final report", () => {
  const summary = (falseCuts: number, missingCuts: number, werMean: number, p95: number) => ({ phrases: 0, expectedPhrases: 0, clocks: { closeMs: { p50: 0, p95: 0 }, queueMs: { p50: 0, p95: 0 }, decodeMs: { p50: 0, p95: 0 }, eventMs: { p50: 0, p95: 0 }, perceivedMs: { p50: 0, p95: p95 } }, falseCuts, missingCuts, seedsWithCutErrors: 0, werMean, werMax: werMean });
  test.each([
    ["equal", summary(1, 1, 0.1, 900), true],
    ["fewer cut errors", summary(0, 0, 0.1, 900), true],
    ["more false cuts", summary(2, 1, 0.1, 900), false],
    ["more missing cuts", summary(1, 2, 0.1, 900), false],
    ["worse WER", summary(1, 1, 0.2, 900), false],
    ["worse p95", summary(1, 1, 0.1, 901), false],
  ])("adaptive rule (plan section 8): %s", (_name, adaptive, expected) => {
    expect(adaptiveRuleMet(summary(1, 1, 0.1, 900), adaptive)).toBe(expected);
  });

  test("a fresh run reproduces the committed final JSON and report", async () => {
    const root = join(import.meta.dir, "..", "..");
    const fresh = await buildFinalComparison();
    expect(JSON.parse(readFileSync(join(root, FINAL_JSON), "utf8"))).toEqual(JSON.parse(JSON.stringify(fresh)));
    expect(readFileSync(join(root, FINAL_REPORT), "utf8")).toBe(renderFinalReport(fresh));
  }, 90_000);
});

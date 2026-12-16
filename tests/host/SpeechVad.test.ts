import { describe, expect, test } from "bun:test";

import { EnergyVad, VadCutter } from "@agent-harness/host/speech/Vad";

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

import { expect, test } from "bun:test";
import { createChunker, createResampler, downmixToMono, floatToPcm16, FRAME_MS, pcm16Level, resampleToMono16k, SAMPLE_RATE_HZ } from "@agent-harness/app/features/dictation/Audio";

const ramp = (n: number) => Float32Array.from({ length: n }, (_, i) => i);
const wave = (n: number) => Float32Array.from({ length: n }, (_, i) => Math.sin(i / 17));

test("constants: 100 ms at 16 kHz", () => {
  expect([SAMPLE_RATE_HZ, FRAME_MS]).toEqual([16000, 100]);
});

test("downmix averages interleaved channels", () => {
  expect(Array.from(downmixToMono(Float32Array.of(1, 0, 0, 1, -1, 1), 2))).toEqual([0.5, 0.5, 0]);
});

test.each([
  ["16k mono passes through", 16000, 1, 100, 100],
  ["16k stereo downmixes", 16000, 2, 200, 100],
  ["48k to 16k", 48000, 1, 4800, 1600],
  ["44.1k to 16k", 44100, 1, 4410, 1600],
])("resample length: %s", (_name, rate, channels, inLen, outLen) => {
  expect(resampleToMono16k(ramp(inLen), rate, channels)).toHaveLength(outLen);
});

test.each([
  ["48k", 48000, 3],
  ["44.1k", 44100, 2.75625],
])("resample values follow the ramp at %s", (_name, rate, step) => {
  const out = resampleToMono16k(ramp(4800), rate, 1);
  for (const k of [0, 1, 10, 500]) expect(out[k]).toBeCloseTo(k * step, 2);
});

test.each([[[1]], [[100]], [[2205]], [[1, 7, 1000, 4409]]])("streaming equals one-shot when split at %p", (splits) => {
  const input = wave(4410);
  const whole = resampleToMono16k(input, 44100, 1);
  const resampler = createResampler(44100);
  const parts: Float32Array[] = [];
  let from = 0;
  for (const at of [...splits, input.length]) {
    parts.push(resampler.push(input.slice(from, at)));
    from = at;
  }
  const joined = Float32Array.from(parts.flatMap((p) => Array.from(p)));
  expect(joined).toHaveLength(whole.length);
  for (let i = 0; i < whole.length; i++) expect(joined[i]).toBeCloseTo(whole[i] as number, 5);
});

test("floatToPcm16 scales and clips", () => {
  expect(Array.from(floatToPcm16(Float32Array.of(2, -2, 0.5, -0.5, 0)))).toEqual([32767, -32768, 16384, -16384, 0]);
});

test.each([
  ["silence", new Int16Array(10), 0],
  ["empty", new Int16Array(0), 0],
  ["full scale", new Int16Array(10).fill(-32768), 1],
  ["half scale", new Int16Array(10).fill(16384), 0.5],
])("level: %s", (_name, frame, level) => {
  expect(pcm16Level(frame)).toBeCloseTo(level, 3);
});

test("chunker regroups odd pushes into exact frames", () => {
  const chunker = createChunker();
  const counts = [1000, 1000, 700, 2000].map((n) => chunker.push(new Int16Array(n)).length);
  expect(counts).toEqual([0, 1, 0, 1]);
});

test("chunker keeps sample order across frames", () => {
  const chunker = createChunker(4);
  const frames = [...chunker.push(Int16Array.of(1, 2, 3)), ...chunker.push(Int16Array.of(4, 5, 6, 7, 8, 9))];
  expect(frames.map((f) => Array.from(f))).toEqual([[1, 2, 3, 4], [5, 6, 7, 8]]);
});

test("flush zero-pads the remainder once, then is empty", () => {
  const chunker = createChunker(4);
  chunker.push(Int16Array.of(1, 2, 3, 4, 5, 6));
  expect(Array.from(chunker.flush() ?? [])).toEqual([5, 6, 0, 0]);
  expect(chunker.flush()).toBeNull();
});

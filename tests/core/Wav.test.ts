import { describe, expect, test } from "bun:test";
import { AiErrorCode } from "../../packages/core/src/ErrorCodes";
import { base64ToBytes, bytesToBase64, decodeWav, encodePcm16Wav, UnsupportedAudioFormatError } from "../../packages/core/src/Wav";

const good = () => encodePcm16Wav(Float32Array.from([0, 0.5, -0.5, 1, -1]));
const patch = (fn: (v: DataView) => void) => {
  const b = good();
  fn(new DataView(b.buffer));
  return b;
};

describe("Wav codec", () => {
  test("encode then decode round trips within 1/32768", () => {
    const input = Float32Array.from([0, 0.25, -0.25, 0.999, -1, 0.1234]);
    const out = decodeWav(encodePcm16Wav(input));
    expect(out.length).toBe(input.length);
    input.forEach((v, i) => expect(Math.abs(out[i]! - v)).toBeLessThanOrEqual(1 / 32768 + 1e-9));
  });

  test("Int16 input is kept exactly", () => {
    const out = decodeWav(encodePcm16Wav(Int16Array.from([0, 1, -32768, 32767])));
    expect(Array.from(out)).toEqual([0, 1 / 32768, -1, 32767 / 32768]);
  });

  test("base64 helpers round trip", () => {
    const bytes = new Uint8Array(70000).map((_, i) => i % 251);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  });

  test("an unknown chunk before data is skipped, and an oversize data size is clamped", () => {
    const base = good();
    const extra = new Uint8Array([...new TextEncoder().encode("LIST"), 3, 0, 0, 0, 1, 2, 3, 0]);
    const bytes = new Uint8Array([...base.subarray(0, 36), ...extra, ...base.subarray(36)]);
    new DataView(bytes.buffer).setUint32(36 + extra.length + 4, 0x7fffffff, true);
    expect(decodeWav(bytes).length).toBe(5);
  });

  const refused: [string, () => Uint8Array, RegExp][] = [
    ["not RIFF", () => new TextEncoder().encode("hello world, this is not audio"), /RIFF/],
    ["stereo", () => patch((v) => v.setUint16(22, 2, true)), /channels/],
    ["8 kHz", () => patch((v) => v.setUint32(24, 8000, true)), /8000/],
    ["8 bit", () => patch((v) => v.setUint16(34, 8, true)), /bits/],
    ["float format", () => patch((v) => v.setUint16(20, 3, true)), /PCM/],
    ["truncated header", () => good().subarray(0, 20), /fmt/],
    ["no data chunk", () => good().subarray(0, 36), /data/],
  ];
  test.each(refused)("refuses %s", (_name, make, message) => {
    let error: unknown;
    try {
      decodeWav(make());
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(UnsupportedAudioFormatError);
    expect((error as UnsupportedAudioFormatError).code).toBe(AiErrorCode.UnsupportedAudioFormat);
    expect((error as Error).message).toMatch(message);
  });
});

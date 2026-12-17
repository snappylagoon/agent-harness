/** PCM16 mono 16 kHz WAV codec. Pure and browser-safe (DataView and typed arrays; no Buffer, no node:). */
import { AiErrorCode } from "./ErrorCodes";
import { SPEECH_BYTES_PER_SAMPLE, SPEECH_SAMPLE_RATE } from "./Speech";

/** The audio is not PCM16 mono 16 kHz WAV; the message says what was wrong. */
export class UnsupportedAudioFormatError extends Error {
  readonly code = AiErrorCode.UnsupportedAudioFormat;
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedAudioFormatError";
  }
}

export function pcm16ToFloat32(samples: Int16Array): Float32Array {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i]! / 32768;
  return out;
}

/** Clamps to [-1, 1] and scales to Int16. */
export function float32ToPcm16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]!));
    out[i] = Math.min(32767, Math.round(v * 32768));
  }
  return out;
}

function tag(view: DataView, at: number): string {
  return String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
}

function writeTag(view: DataView, at: number, text: string): void {
  for (let i = 0; i < 4; i++) view.setUint8(at + i, text.charCodeAt(i));
}

export function encodePcm16Wav(samples: Int16Array | Float32Array): Uint8Array<ArrayBuffer> {
  const pcm = samples instanceof Int16Array ? samples : float32ToPcm16(samples);
  const dataBytes = pcm.length * SPEECH_BYTES_PER_SAMPLE;
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);
  writeTag(view, 0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeTag(view, 8, "WAVE");
  writeTag(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SPEECH_SAMPLE_RATE, true);
  view.setUint32(28, SPEECH_SAMPLE_RATE * SPEECH_BYTES_PER_SAMPLE, true);
  view.setUint16(32, SPEECH_BYTES_PER_SAMPLE, true);
  view.setUint16(34, 16, true);
  writeTag(view, 36, "data");
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < pcm.length; i++) view.setInt16(44 + i * 2, pcm[i]!, true);
  return out;
}

/** Validates the header (PCM, 1 channel, 16000 Hz, 16 bits) and returns the samples as Float32. Throws `UnsupportedAudioFormatError`. */
export function decodeWav(bytes: Uint8Array): Float32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12 || tag(view, 0) !== "RIFF" || tag(view, 8) !== "WAVE") throw new UnsupportedAudioFormatError("the audio is not a RIFF/WAVE file");
  let fmtSeen = false;
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const id = tag(view, pos);
    const size = view.getUint32(pos + 4, true);
    const body = pos + 8;
    if (id === "fmt ") {
      if (size < 16 || body + 16 > bytes.length) throw new UnsupportedAudioFormatError("the WAV fmt chunk is truncated");
      const format = view.getUint16(body, true);
      const channels = view.getUint16(body + 2, true);
      const rate = view.getUint32(body + 4, true);
      const bits = view.getUint16(body + 14, true);
      if (format !== 1) throw new UnsupportedAudioFormatError(`the WAV is not PCM (format ${format})`);
      if (channels !== 1) throw new UnsupportedAudioFormatError(`the WAV has ${channels} channels, not 1`);
      if (rate !== SPEECH_SAMPLE_RATE) throw new UnsupportedAudioFormatError(`the WAV sample rate is ${rate} Hz, not ${SPEECH_SAMPLE_RATE}`);
      if (bits !== 16) throw new UnsupportedAudioFormatError(`the WAV has ${bits} bits per sample, not 16`);
      fmtSeen = true;
    } else if (id === "data") {
      if (!fmtSeen) throw new UnsupportedAudioFormatError("the WAV has no fmt chunk before its data");
      const end = Math.min(bytes.length, body + size);
      const count = Math.floor((end - body) / SPEECH_BYTES_PER_SAMPLE);
      const out = new Float32Array(count);
      for (let i = 0; i < count; i++) out[i] = view.getInt16(body + i * 2, true) / 32768;
      return out;
    }
    pos = body + size + (size & 1);
  }
  throw new UnsupportedAudioFormatError(fmtSeen ? "the WAV has no data chunk" : "the WAV has no fmt chunk");
}

/** Base64 of bytes without Buffer (chunked `btoa`). */
export function bytesToBase64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

export function base64ToBytes(base64: string): Uint8Array {
  const text = atob(base64);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

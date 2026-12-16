// Pure audio helpers for dictation: downmix, resample to 16 kHz mono, PCM16 conversion, meter level, 100 ms framing.

export const SAMPLE_RATE_HZ = 16000;
export const FRAME_MS = 100;
export const FRAME_SAMPLES = (SAMPLE_RATE_HZ * FRAME_MS) / 1000;

/** Averages interleaved channels into one. */
export function downmixToMono(input: Float32Array, channels: number): Float32Array {
  if (channels <= 1) return input;
  const frames = Math.floor(input.length / channels);
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += input[i * channels + c] ?? 0;
    out[i] = sum / channels;
  }
  return out;
}

export interface Resampler {
  /** Mono samples in, 16 kHz mono samples out; the fractional position carries across calls. */
  push(mono: Float32Array): Float32Array;
}

/** Linear interpolation resampler; streaming and one-shot give the same samples. */
export function createResampler(inputRate: number): Resampler {
  const step = inputRate / SAMPLE_RATE_HZ;
  let tail = new Float32Array(0);
  let pos = 0;
  return {
    push(mono) {
      if (inputRate === SAMPLE_RATE_HZ) return mono.slice();
      const buf = new Float32Array(tail.length + mono.length);
      buf.set(tail);
      buf.set(mono, tail.length);
      const out: number[] = [];
      while (Math.floor(pos) + 1 < buf.length) {
        const i = Math.floor(pos);
        const f = pos - i;
        out.push((buf[i] as number) * (1 - f) + (buf[i + 1] as number) * f);
        pos += step;
      }
      const drop = Math.min(Math.floor(pos), buf.length);
      tail = buf.slice(drop);
      pos -= drop;
      return Float32Array.from(out);
    },
  };
}

export function resampleToMono16k(input: Float32Array, inputRate: number, channels: number): Float32Array {
  return createResampler(inputRate).push(downmixToMono(input, channels));
}

/** Clamps to [-1, 1] and scales to signed 16 bit. */
export function floatToPcm16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i] as number));
    out[i] = Math.round(s < 0 ? s * 32768 : s * 32767);
  }
  return out;
}

/** RMS level 0..1 of a PCM16 frame, for the meter. */
export function pcm16Level(frame: Int16Array): number {
  if (frame.length === 0) return 0;
  let sum = 0;
  for (const v of frame) sum += v * v;
  return Math.min(1, Math.sqrt(sum / frame.length) / 32768);
}

export interface Chunker {
  /** Returns every complete frame now available. */
  push(samples: Int16Array): Int16Array[];
  /** The remainder zero-padded to one full frame, or null when nothing is pending. Resets the buffer. */
  flush(): Int16Array | null;
}

/** Regroups arbitrary-size pushes into exact frames (default 1600 samples = 100 ms at 16 kHz). */
export function createChunker(frameSamples: number = FRAME_SAMPLES): Chunker {
  let pending = new Int16Array(0);
  return {
    push(samples) {
      const all = new Int16Array(pending.length + samples.length);
      all.set(pending);
      all.set(samples, pending.length);
      const frames: Int16Array[] = [];
      let offset = 0;
      while (all.length - offset >= frameSamples) {
        frames.push(all.slice(offset, offset + frameSamples));
        offset += frameSamples;
      }
      pending = all.slice(offset);
      return frames;
    },
    flush() {
      if (pending.length === 0) return null;
      const frame = new Int16Array(frameSamples);
      frame.set(pending);
      pending = new Int16Array(0);
      return frame;
    },
  };
}

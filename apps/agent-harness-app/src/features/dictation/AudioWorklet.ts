
export const CAPTURE_PROCESSOR_NAME = "dictation-capture";
export const QUANTA_PER_MESSAGE = 8;

export const CAPTURE_PROCESSOR_SOURCE = `
class DictationCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.pending = [];
    this.channels = 1;
    this.quanta = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channels = input.length;
    const frames = input[0].length;
    const block = new Float32Array(frames * channels);
    for (let c = 0; c < channels; c++) {
      for (let i = 0; i < frames; i++) block[i * channels + c] = input[c][i];
    }
    this.channels = channels;
    this.pending.push(block);
    this.quanta += 1;
    if (this.quanta >= ${QUANTA_PER_MESSAGE}) {
      let total = 0;
      for (const b of this.pending) total += b.length;
      const samples = new Float32Array(total);
      let offset = 0;
      for (const b of this.pending) { samples.set(b, offset); offset += b.length; }
      this.pending = [];
      this.quanta = 0;
      this.port.postMessage({ channels: this.channels, samples }, [samples.buffer]);
    }
    return true;
  }
}
registerProcessor("${CAPTURE_PROCESSOR_NAME}", DictationCapture);
`;

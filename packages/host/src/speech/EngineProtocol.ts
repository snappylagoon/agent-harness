/**
 * The messages between the host and the engine child process: one JSON object per line over the child's stdin (requests) and stdout
 * (replies). Audio is the Float32 samples little-endian, base64. The child answers every request id exactly once.
 */
export const EngineOp = { Load: "load", Transcribe: "transcribe", Unload: "unload" } as const;
export type EngineOp = (typeof EngineOp)[keyof typeof EngineOp];

export type EngineRequest =
  | { readonly id: number; readonly op: typeof EngineOp.Load; readonly modelPath: string; readonly modulePath: string | null; readonly useGpu: boolean }
  | { readonly id: number; readonly op: typeof EngineOp.Transcribe; readonly pcmB64: string; readonly language: string | null; readonly prompt: string | null }
  | { readonly id: number; readonly op: typeof EngineOp.Unload };

/** The load reply names the backend the model runs on; `text` is a transcribe reply. */
export type EngineReply = { readonly id: number; readonly ok: true; readonly text?: string; readonly backend?: EngineBackend } | { readonly id: number; readonly ok: false; readonly error: string };

export const EngineBackend = { Cpu: "cpu", Gpu: "gpu" } as const;
export type EngineBackend = (typeof EngineBackend)[keyof typeof EngineBackend];

export const encodeLine = (message: EngineRequest | EngineReply): string => `${JSON.stringify(message)}\n`;

export function pcmToB64(pcm: Float32Array): string {
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64");
}

export function pcmFromB64(b64: string): Float32Array {
  const bytes = Buffer.from(b64, "base64");
  const copy = new Uint8Array(bytes.length - (bytes.length % 4));
  copy.set(bytes.subarray(0, copy.length));
  return new Float32Array(copy.buffer);
}

/** Splits a byte stream into lines (a line may arrive in several chunks). */
export class LineSplitter {
  private rest = "";
  private readonly decoder = new TextDecoder();

  push(chunk: Uint8Array): string[] {
    this.rest += this.decoder.decode(chunk, { stream: true });
    const lines = this.rest.split("\n");
    this.rest = lines.pop() ?? "";
    return lines.filter((line) => line.trim() !== "");
  }
}

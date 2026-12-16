import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";

/** The port as `LocalTranscriber` in core states it (copied as a shape: this package does not depend on core). */
export interface LocalTranscriberPort {
  availability(): { available: true } | { available: false; reason: string };
  transcribe(pcm: Float32Array, language: string | null, signal?: AbortSignal): Promise<string>;
}

export type LocalTranscriberOptions = {
  /** The local speech-to-text engine. Given from code, never from a file. */
  readonly transcriber: LocalTranscriberPort;
};

/**
 * The `localTranscriber` seam: the host's local speech-to-text engine. The service is the port itself, because the `local`
 * provider reads `ctx.get("localTranscriber")` as a `LocalTranscriber`; both calls forward to the engine given.
 */
export class LocalTranscriberService extends Service implements LocalTranscriberPort {
  constructor(
    ctx: Context,
    private readonly transcriber: LocalTranscriberPort,
  ) {
    super(ctx, "localTranscriber");
  }

  availability(): ReturnType<LocalTranscriberPort["availability"]> {
    return this.transcriber.availability();
  }

  transcribe(pcm: Float32Array, language: string | null, signal?: AbortSignal): Promise<string> {
    return this.transcriber.transcribe(pcm, language, signal);
  }
}

/** Plugin `localTranscriber`: provides the `localTranscriber` seam from the port in its options (a host mounts it from code). */
export default definePlugin<LocalTranscriberOptions>({
  name: "localTranscriber",
  apply(ctx, options) {
    new LocalTranscriberService(ctx, options.transcriber);
  },
});

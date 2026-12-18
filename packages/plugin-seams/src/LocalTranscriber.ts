import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";

/** The port as `LocalTranscriber` in core states it (copied as a shape: this package does not depend on core). */
export interface LocalTranscriberPort {
  availability(model?: string): { available: true } | { available: false; reason: string };
  transcribe(pcm: Float32Array, language: string | null, signal?: AbortSignal, options?: { readonly model?: string | undefined; readonly prompt?: string | undefined }): Promise<string>;
  /** Load the model and run the warm-up; never rejects. Absent on an engine that cannot warm. */
  warm?(model?: string): Promise<void>;
}

export type LocalTranscriberOptions = {
  /**
   * The local speech-to-text engine, as a function that returns it. Given from code, never from a file. It is a function because the plugin loader
   * (the path of the compiled app, where modules come from the module map) copies option values: a class instance would arrive as a plain object
   * without its methods (`availability is not a function`); a function is kept.
   */
  readonly source: () => LocalTranscriberPort;
};

/**
 * The `localTranscriber` seam: the host's local speech-to-text engine. The service is the port itself, because the `local`
 * provider reads `ctx.get("localTranscriber")` as a `LocalTranscriber`; the calls forward to the engine given.
 */
export class LocalTranscriberService extends Service implements LocalTranscriberPort {
  constructor(
    ctx: Context,
    private readonly transcriber: LocalTranscriberPort,
  ) {
    super(ctx, "localTranscriber");
  }

  availability(model?: string): ReturnType<LocalTranscriberPort["availability"]> {
    return this.transcriber.availability(model);
  }

  transcribe(pcm: Float32Array, language: string | null, signal?: AbortSignal, options?: Parameters<LocalTranscriberPort["transcribe"]>[3]): Promise<string> {
    return this.transcriber.transcribe(pcm, language, signal, options);
  }

  async warm(model?: string): Promise<void> {
    await this.transcriber.warm?.(model);
  }
}

/** Plugin `localTranscriber`: provides the `localTranscriber` seam from the port in its options (a host mounts it from code). */
export default definePlugin<LocalTranscriberOptions>({
  name: "localTranscriber",
  capabilities: [],
  apply(ctx, options) {
    new LocalTranscriberService(ctx, options.source());
  },
});

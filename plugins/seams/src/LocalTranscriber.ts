import { Service, definePlugin } from "@agent-harness/plugin-sdk";
import type { Context } from "@agent-harness/plugin-sdk";

export interface LocalTranscriberPort {
  availability(model?: string): { available: true } | { available: false; reason: string };
  transcribe(pcm: Float32Array, language: string | null, signal?: AbortSignal, options?: { readonly model?: string | undefined; readonly prompt?: string | undefined }): Promise<string>;
  warm?(model?: string): Promise<void>;
}

export type LocalTranscriberOptions = {
  readonly source: () => LocalTranscriberPort;
};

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

export default definePlugin<LocalTranscriberOptions>({
  name: "localTranscriber",
  capabilities: [],
  apply(ctx, options) {
    new LocalTranscriberService(ctx, options.source());
  },
});

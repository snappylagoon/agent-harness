import { z } from "zod";

import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IEmbeddingService } from "@agent-harness/kernel";

import { type MemoryEmbedding } from "@agent-harness/sessions/services";
import { MemoryEmbeddingSchema } from "@agent-harness/sessions/MemoryQuery";

export const EmbeddingOptionsSchema = z.strictObject({
  model: z.string().min(1).default("none"),
  dimensions: z.number().int().positive().optional(),
  batch: z.number().int().min(1).max(256).optional(),
  maxAttempts: z.number().int().min(1).optional(),
});
export type EmbeddingOptions = z.input<typeof EmbeddingOptionsSchema>;

export class EmbeddingService extends Service implements IEmbeddingService {
  readonly embedding: MemoryEmbedding | null;

  constructor(ctx: Context, options: EmbeddingOptions = {}) {
    super(ctx, "embedding");
    const given = EmbeddingOptionsSchema.parse(options);
    const { model, ...rest } = given;
    this.embedding = model === "none" ? null : MemoryEmbeddingSchema.parse({ model, ...rest });
  }

  get model(): string | null {
    return this.embedding?.model ?? null;
  }

  embeddingFor(model?: string, dimensions?: number): MemoryEmbedding | null {
    if (model === undefined || model === "none" || model === this.embedding?.model) {
      return this.embedding;
    }
    return MemoryEmbeddingSchema.parse({
      model,
      ...(dimensions === undefined ? {} : { dimensions }),
      ...(this.embedding === null ? {} : { batch: this.embedding.batch, maxAttempts: this.embedding.maxAttempts }),
    });
  }
}

export function liveEmbedding(ctx: Context): () => MemoryEmbedding | null {
  return () => (ctx.get("embedding") as EmbeddingService | undefined)?.embedding ?? null;
}

export default definePlugin<EmbeddingOptions>({
  name: "embedding",
  capabilities: [],
  apply(ctx, options) {
    new EmbeddingService(ctx, options);
  },
});

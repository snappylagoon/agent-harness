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
  /** Set by the host when a person chose the model (`embedding.set`): plugin collections then follow it, even `none`. */
  chosen: z.boolean().optional(),
});
export type EmbeddingOptions = z.input<typeof EmbeddingOptionsSchema>;

export class EmbeddingService extends Service implements IEmbeddingService {
  readonly embedding: MemoryEmbedding | null;
  /** What the row gave, parsed. The host keeps `batch` and `maxAttempts` from it when a person changes the model. */
  readonly given: z.output<typeof EmbeddingOptionsSchema>;
  readonly chosen: boolean;

  constructor(ctx: Context, options: EmbeddingOptions = {}) {
    super(ctx, "embedding");
    const given = EmbeddingOptionsSchema.parse(options);
    this.given = given;
    const { model, chosen, ...rest } = given;
    this.chosen = chosen === true;
    this.embedding = model === "none" ? null : MemoryEmbeddingSchema.parse({ model, ...rest });
  }

  get model(): string | null {
    return this.embedding?.model ?? null;
  }

  embeddingFor(model?: string, dimensions?: number): MemoryEmbedding | null {
    if (this.chosen) {
      return this.embedding;
    }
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

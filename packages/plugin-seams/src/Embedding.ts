import { z } from "zod";

import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IEmbeddingService } from "@agent-harness/kernel";

import { type MemoryEmbedding } from "@agent-harness/sessions/services";
import { MemoryEmbeddingSchema } from "@agent-harness/sessions/MemoryQuery";

/**
 * What an `embedding` row says. `model` is `none` (the default: search by words, grep and glob only) or an embedding model of
 * the `models` registry (`<provider>:<model>`); the rest is the setting that goes with it (`MemoryEmbedding`).
 *
 *     - id: embedding
 *       module: "@agent-harness/plugin-seams/Embedding"
 *       options: { model: "bedrock-eu:amazon.titan-embed-text-v2:0", dimensions: 1024 }
 */
export const EmbeddingOptionsSchema = z.strictObject({
  model: z.string().min(1).default("none"),
  dimensions: z.number().int().positive().optional(),
  batch: z.number().int().min(1).max(256).optional(),
  maxAttempts: z.number().int().min(1).optional(),
});
export type EmbeddingOptions = z.input<typeof EmbeddingOptionsSchema>;

/** The `embedding` seam: the one place the embedding model is set. Tools, recall, history search and the drain all read it. */
export class EmbeddingService extends Service implements IEmbeddingService {
  /** The full setting, or null: no embedding. */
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

  /**
   * The setting for one collection's model (`vector.model` of a plugin collection manifest). Absent, `none` or equal to the global
   * model: the global setting (its batch and attempts too). Another model: the same batch and attempts with that model and
   * `dimensions`. Plain data in, plain data out.
   */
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

/** The embedding as it is at each call: the seam's, or null (none) while no `embedding` plugin is mounted. */
export function liveEmbedding(ctx: Context): () => MemoryEmbedding | null {
  return () => (ctx.get("embedding") as EmbeddingService | undefined)?.embedding ?? null;
}

/** Plugin `embedding`: provides the `embedding` seam. */
export default definePlugin<EmbeddingOptions>({
  name: "embedding",
  capabilities: [],
  apply(ctx, options) {
    new EmbeddingService(ctx, options);
  },
});

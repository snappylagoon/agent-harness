import { z } from "zod";

/**
 * What the extraction model is told about labels (`sessions/records/MemoryLabel.ts` is the registry): the mode of the
 * session (`graph.memory.labels.mode`) and the labels it may choose from. The session layer builds it for each turn and hands
 * it to `factExtraction` as its `labels` option.
 */

/** What the model may do with labels: no tags, only the registry's, or new ones too (they join the registry). */
export const MemoryLabelsMode = { Off: "off", Existing: "existing", Create: "create" } as const;
export type MemoryLabelsMode = (typeof MemoryLabelsMode)[keyof typeof MemoryLabelsMode];
export const MemoryLabelsModeSchema = z.enum(MemoryLabelsMode);

const NamedLabelSchema = z.object({ name: z.string().min(1), description: z.string().default("") });

export const FactLabelsSchema = z.object({
  mode: MemoryLabelsModeSchema,
  /** The categories a fact may have: the registry's. */
  kinds: z.array(NamedLabelSchema).default(() => []),
  /** The labels a fact may carry as tags: the registry's, categories too. */
  tags: z.array(NamedLabelSchema).default(() => []),
});
export type FactLabels = z.infer<typeof FactLabelsSchema>;

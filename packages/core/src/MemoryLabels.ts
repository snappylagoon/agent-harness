import { z } from "zod";


export const MemoryLabelsMode = { Off: "off", Existing: "existing", Create: "create" } as const;
export type MemoryLabelsMode = (typeof MemoryLabelsMode)[keyof typeof MemoryLabelsMode];
export const MemoryLabelsModeSchema = z.enum(MemoryLabelsMode);

const NamedLabelSchema = z.object({ name: z.string().min(1), description: z.string().default("") });

export const FactLabelsSchema = z.object({
  mode: MemoryLabelsModeSchema,
  kinds: z.array(NamedLabelSchema).default(() => []),
  tags: z.array(NamedLabelSchema).default(() => []),
});
export type FactLabels = z.infer<typeof FactLabelsSchema>;

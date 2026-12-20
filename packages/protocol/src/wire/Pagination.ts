import { z } from "zod";

export const cursorParam = z.string().optional().meta({ description: "Opaque cursor from a previous page" });

export const limitParam = (min: number, max: number, fallback?: number) => {
  const base = z.number().int().min(min).max(max);
  return fallback === undefined ? base.optional() : base.default(fallback);
};

export const page = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), next_cursor: z.string().nullable() });

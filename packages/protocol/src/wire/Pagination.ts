import { z } from "zod";

/** The request side of every list: `cursor` is opaque and valid only for the method and filters that produced it. */
export const cursorParam = z.string().optional().meta({ description: "Opaque cursor from a previous page" });

/** A `limit` with the bounds the service enforces. */
export const limitParam = (min: number, max: number, fallback?: number) => {
  const base = z.number().int().min(min).max(max);
  return fallback === undefined ? base.optional() : base.default(fallback);
};

/** The result side of every list: `{ items, next_cursor }`. `next_cursor` is `null` on the last page and on a list that is not paged. */
export const page = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), next_cursor: z.string().nullable() });

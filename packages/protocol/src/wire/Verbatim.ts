import type { z } from "zod";

export const VERBATIM_META_KEY = "x-wire-case";

export function verbatim<T extends z.ZodType>(schema: T, why: string, id?: string): T {
  return schema.meta({ [VERBATIM_META_KEY]: "verbatim", description: why, ...(id === undefined ? {} : { id }) }) as T;
}

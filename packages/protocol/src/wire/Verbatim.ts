import type { z } from "zod";

/**
 * The case-mapping exception marker (docs/specs/PROTOCOL_CATALOGUE.md, E1 and E2): a schema marked `verbatim` keeps the field names
 * of the value as they are, at every depth, because converting them would corrupt data. `toWire` and `fromWire` stop at it, and the
 * generated JSON Schema carries the mark (`x-wire-case: "verbatim"`).
 *
 * - E1: a `settings` object (a sparse `AiAgentConfig` or `SessionConfig`) holds maps keyed by tool names, so it keeps its own spelling.
 * - E2: a feed line is the trace line the trace writer stores; its event keeps the event's own camelCase field names.
 *
 * Call it last on a schema: a wrapper (`.optional()`, `.nullable()`) is looked through, but the mark is read from the node it is on.
 */
export const VERBATIM_META_KEY = "x-wire-case";

export function verbatim<T extends z.ZodType>(schema: T, why: string, id?: string): T {
  return schema.meta({ [VERBATIM_META_KEY]: "verbatim", description: why, ...(id === undefined ? {} : { id }) }) as T;
}

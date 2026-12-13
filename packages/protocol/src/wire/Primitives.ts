import { z } from "zod";

// The scalar shapes every wire object is built from (docs/specs/PROTOCOL_CATALOGUE.md, section 1.2).

/** An opaque id. Clients must not parse it (most are UUIDs; a job id is `j_...`, an ask id `approve:<tool_use_id>`). */
export const Id = z.string().min(1);

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

/** ISO 8601 in UTC with a `Z`, as `Date.toISOString()` writes it. */
export const Timestamp = z
  .string()
  .refine((value) => ISO_UTC.test(value) && !Number.isNaN(Date.parse(value)), "not an ISO 8601 UTC timestamp")
  .meta({ format: "date-time" });

/** A date with no time (`YYYY-MM-DD`). */
export const DateOnly = z
  .string()
  .refine((value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)), "not a YYYY-MM-DD date")
  .meta({ format: "date" });

/** Money and prices: a decimal string, never a number. */
export const Money = z.string().meta({ description: "A decimal string, for example 0.0123" });

export const Count = z.number().int().min(0);

/** An open map whose keys belong to the caller or to a schema outside the catalogue: its keys are never converted. */
export const OpenMap = z.record(z.string(), z.unknown());

/** A map of strings to strings (`labels`, `metadata`). */
export const StringMap = z.record(z.string(), z.string());

/** A date-time as a query bound is the same shape as a timestamp. */
export const IsoInstant = Timestamp;

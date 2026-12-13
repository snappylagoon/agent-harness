import { z } from "zod";

import { OpenMap } from "./Primitives";

/** The error of an envelope and of a WebSocket response: `details` is the service's `detail` object or `null`. */
export const ErrorBody = z.object({
  code: z.string().min(1),
  message: z.string(),
  details: OpenMap.nullable(),
});
export type ErrorBody = z.infer<typeof ErrorBody>;

/** `{ ok: true, data }`. */
export const okEnvelope = <T extends z.ZodType>(data: T) => z.object({ ok: z.literal(true), data });

/** `{ ok: false, error }`. */
export const ErrorEnvelope = z.object({ ok: z.literal(false), error: ErrorBody });
export type ErrorEnvelope = z.infer<typeof ErrorEnvelope>;

/** The REST envelope: `{ ok: true, data } | { ok: false, error: { code, message, details } }`. */
export const envelope = <T extends z.ZodType>(data: T) => z.discriminatedUnion("ok", [okEnvelope(data), ErrorEnvelope]);

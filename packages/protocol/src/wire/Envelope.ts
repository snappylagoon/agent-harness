import { z } from "zod";

import { OpenMap } from "./Primitives";

export const ErrorBody = z.object({
  code: z.string().min(1),
  message: z.string(),
  details: OpenMap.nullable(),
});
export type ErrorBody = z.infer<typeof ErrorBody>;

export const okEnvelope = <T extends z.ZodType>(data: T) => z.object({ ok: z.literal(true), data });

export const ErrorEnvelope = z.object({ ok: z.literal(false), error: ErrorBody });
export type ErrorEnvelope = z.infer<typeof ErrorEnvelope>;

export const envelope = <T extends z.ZodType>(data: T) => z.discriminatedUnion("ok", [okEnvelope(data), ErrorEnvelope]);

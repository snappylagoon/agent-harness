/**
 * Shared pieces of the perception kind schemas: the request envelope (as OpenRouter's decisions request), the response
 * parts and the geometry of the Hugging Face task APIs. Wire fields are snake_case.
 *
 * `provider` and `trace` are permissive records here: core does not import the generated OpenRouter schemas.
 * An asset is `{data, media_type}`: `data` is base64 (no data-URL prefix), `media_type` its MIME type.
 */
import { z } from "zod";

export const zAsset = z.object({ data: z.string().min(1), media_type: z.string().min(1) });
export type Asset = z.infer<typeof zAsset>;

export const zBox = z.object({ top: z.number(), bottom: z.number(), left: z.number(), right: z.number() });
export type Box = z.infer<typeof zBox>;

export const zLabel = z.object({ label: z.string(), score: z.number().min(0).max(1) });
export type Label = z.infer<typeof zLabel>;

/** A mask as a base64 image string. */
export const zMask = z.string().min(1);
export type Mask = z.infer<typeof zMask>;

export const zKeypoint = z.object({ label: z.string(), x: z.number(), y: z.number(), score: z.number().min(0).max(1) });
export type Keypoint = z.infer<typeof zKeypoint>;

export const zUsage = z.object({
  prompt_tokens: z.number().optional(),
  total_tokens: z.number().optional(),
  cost: z.number().optional(),
});
export type Usage = z.infer<typeof zUsage>;

const requestEnvelope = {
  model: z.string().min(1),
  provider: z.record(z.string(), z.unknown()).optional(),
  assets: z.record(z.string(), zAsset),
  session_id: z.string().max(256).optional(),
  trace: z.record(z.string(), z.unknown()).optional(),
  user: z.string().max(256).optional(),
};

const responseEnvelope = {
  id: z.string(),
  model: z.string(),
  provider: z.string().optional(),
  usage: zUsage.optional(),
};

/** A request: the envelope plus the options of the kind. */
export function requestOf<S extends z.ZodRawShape>(options: S) {
  return z.object({ ...requestEnvelope, ...options });
}

/** A result: the common response parts plus the fields of the kind. */
export function resultOf<S extends z.ZodRawShape>(fields: S) {
  return z.object({ ...responseEnvelope, ...fields });
}

/** The `202` body of a job kind. */
export const zJobAccepted = z.object({ id: z.string(), status: z.string() });
export type JobAccepted = z.infer<typeof zJobAccepted>;

export type Port<Req, Res> = (request: Req, signal?: AbortSignal) => Promise<Res>;

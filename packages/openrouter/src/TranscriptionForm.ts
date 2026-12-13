// The multipart/form-data variant of POST /audio/transcriptions. The generator emits only the JSON body (zSttRequest);
// the form is an inline schema in the spec, so it is written here with the spec's field names (the array parts keep their `[]`).
// Exactly one of `file` and `source_url` is required by the endpoint; the provider says which, this schema only types the parts.
import * as z from "zod";

import { zSttTimestampGranularity } from "./generated/zod.gen.ts";

export const zTranscriptionForm = z.object({
  model: z.string(),
  file: z.instanceof(Blob).optional(),
  source_url: z.string().optional(),
  language: z.string().optional(),
  prompt: z.string().optional(),
  response_format: z.enum(["json", "verbose_json"]).optional(),
  temperature: z.number().min(0).max(1).optional(),
  diarize: z.boolean().optional(),
  "keyterms[]": z.array(z.string().min(1).max(100)).max(1000).optional(),
  "timestamp_granularities[]": z.array(zSttTimestampGranularity).optional(),
  /** JSON-encoded provider preferences object. */
  provider: z.string().optional(),
  session_id: z.string().max(256).optional(),
  trace: z.string().optional(),
  user: z.string().max(256).optional(),
});

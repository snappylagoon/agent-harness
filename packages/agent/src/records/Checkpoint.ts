import { z } from "zod";

/** The lead of the user message that stands in for the messages a summary covers. */
export const SUMMARY_LEAD =
  "Summary of the earlier conversation (the messages before this point are left out; this stands in for them):";

export const KEPT_LEAD =
  "Messages the person wrote earlier, kept word for word as a record of what they said, not as new requests:";

/**
 * A stored checkpoint of the session (a row of the sessions summary table) as the context sees it.
 * Having one in `availableSummaries` hides nothing: an AiContextCompacted record must name it.
 */
export const AiCheckpointSchema = z
  .strictObject({
    id: z.string().min(1),
    content: z.string(),
    coveredTurnIds: z.array(z.string()).readonly().default(() => []),
    coveredMessageIds: z.array(z.string()).readonly().default(() => []),
    throughTurnId: z.string().min(1),
    revision: z.number().int().min(0).default(0),
    kept: z
      .array(z.strictObject({ id: z.string().min(1), text: z.string() }).readonly())
      .readonly()
      .default(() => []),
    skills: z.array(z.string()).readonly().default(() => []),
    tokenCount: z.number().int().min(0).default(0),
  })
  .readonly();
export type AiCheckpoint = z.infer<typeof AiCheckpointSchema>;

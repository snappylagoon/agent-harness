import { z } from "zod";
import { SelfEditPhase } from "./State";

export const SELF_EDIT_DISCOVERY_PAGE_SIZE = 100;
const id = z.string().min(1).max(128).regex(/^[^\x00-\x20\x7f]+$/);
const count = z.number().int().nonnegative().safe();
/** Private invalidation metadata, never execution authority or a public status expansion. */
export const selfEditDiscoveryHintSchema = z.strictObject({ jobId: id, sessionId: id, attempt: count.positive(), revision: count, phase: z.enum(SelfEditPhase) });
export type SelfEditDiscoveryHint = Readonly<z.infer<typeof selfEditDiscoveryHintSchema>>;
export function selfEditDiscoveryHintOf(job: SelfEditDiscoveryHint): SelfEditDiscoveryHint {
  const { jobId, sessionId, attempt, revision, phase } = job;
  return selfEditDiscoveryHintSchema.parse({ jobId, sessionId, attempt, revision, phase });
}
/** cursor is the committed bus head captured BEFORE reading this repository page. */
export const selfEditDiscoveryPageSchema = z.strictObject({ jobs: z.array(selfEditDiscoveryHintSchema).max(SELF_EDIT_DISCOVERY_PAGE_SIZE),
  nextJobId: id.nullable(), complete: z.boolean(), cursor: count }).refine(page => page.complete === (page.nextJobId === null));
export type SelfEditDiscoveryPage = Readonly<z.infer<typeof selfEditDiscoveryPageSchema>>;
export const selfEditDiscoveryEventSchema = z.strictObject({ cursor: count.positive(), job: selfEditDiscoveryHintSchema });
export type SelfEditDiscoveryEvent = Readonly<z.infer<typeof selfEditDiscoveryEventSchema>>;

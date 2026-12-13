import { z } from "zod";
/** Fixed fields only: no env values, tokens, arbitrary metadata or commands cross the durable request boundary. */
const text = z.string().trim().min(1).max(2048).regex(/^[^\x00-\x1f\x7f]+$/);
export const SelfEditCreateSchema = z.strictObject({
  requestId: text.max(128), sessionId: text.max(128), issueId: text.max(128).nullable().default(null),
  target: z.strictObject({
    repoIdentity: text, baseCheckout: text, baseRef: text.regex(/^refs\/heads\/(?!.*\.\.)(?!.*[ ~^:?*\[\\]).+$/),
    capturedBaseSha: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/), deploymentId: text.max(128), deployedBuildId: text.max(128),
  }),
  authorization: z.strictObject({ worktree: z.literal(true), envCopy: z.boolean(), localMerge: z.boolean(), restart: z.boolean() }),
  deadline: z.iso.datetime(),
});
export type CreateSelfEditInput = z.input<typeof SelfEditCreateSchema>;

import { z } from "zod";
import { SelfEditExecutionMode, SelfEditCommandPurpose } from "@agent-harness/protocol";
import type { SelfEditAuthorization } from "./State";
/** Fixed fields only: no env values, tokens, arbitrary metadata or commands cross the durable request boundary. */
const text = z.string().trim().min(1).max(2048).regex(/^[^\x00-\x1f\x7f]+$/);
const argument = z.string().max(2048).regex(/^[^\x00-\x1f\x7f]*$/);
export const SelfEditCreateSchema = z.strictObject({
  requestId: text.max(128), sessionId: text.max(128), issueId: text.max(128).nullable().default(null),
  target: z.strictObject({
    repoIdentity: text, baseCheckout: text, baseRef: text.regex(/^refs\/heads\/(?!.*\.\.)(?!.*[ ~^:?*\[\\]).+$/),
    capturedBaseSha: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/), deploymentId: text.max(128), deployedBuildId: text.max(128),
  }),
  authorization: z.strictObject({ worktree: z.literal(true), envCopy: z.boolean(), localMerge: z.boolean(), restart: z.boolean(),
    executionMode: z.enum(SelfEditExecutionMode),
    commands: z.array(z.strictObject({ purpose: z.enum(SelfEditCommandPurpose), argv: z.array(argument).min(1).max(64).refine(argv => argv[0]!.trim().length > 0), timeoutMs: z.number().int().min(1).max(600000) })).min(1).max(16).refine(commands => commands.some(command => command.purpose === SelfEditCommandPurpose.Gate)),
  }),
  deadline: z.iso.datetime(),
});
export type CreateSelfEditInput = Omit<z.input<typeof SelfEditCreateSchema>, "authorization"> & { readonly authorization: SelfEditAuthorization };

/** Metadata returned by C's read-only native prior-engine proof. JSON never supplies that authority. */
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { managedDesktopOffer } from "@agent-harness/app/sidecar/Managed";
import type { ManagedDesktopOffer } from "@agent-harness/app/sidecar/Managed";

const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/), positive = z.number().int().positive().safe();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const process = z.strictObject({ pid: positive, createdAt: z.string().regex(/^[0-9]{1,24}$/) });
export const ManagedPriorKind = { Captured: "captured", Unchanged: "unchanged", Unavailable: "unavailable" } as const;
export const managedPriorScopeSchema = z.strictObject({ jobId: id, attempt: positive, deploymentId: id });
export const managedPriorAssertionRequestSchema = managedPriorScopeSchema.extend({ snapshotId: digest }).strict();
const unavailable = z.strictObject({ kind: z.literal(ManagedPriorKind.Unavailable) });
export const managedPriorCaptureSchema = z.discriminatedUnion("kind", [unavailable,
  z.strictObject({ kind: z.literal(ManagedPriorKind.Captured), snapshotId: digest })]);
const offer = z.unknown().transform((input, ctx) => {
  try {
    const parsed = managedDesktopOffer(input as ManagedDesktopOffer);
    if (parsed.clientTier !== "desktop" || !isDeepStrictEqual(parsed, input)) throw new Error();
    return parsed;
  } catch { ctx.addIssue({ code: "custom", message: "managed_prior_offer_invalid" }); return z.NEVER; }
});
export const managedPriorAssertionSchema = z.discriminatedUnion("kind", [unavailable,
  managedPriorAssertionRequestSchema.extend({ kind: z.literal(ManagedPriorKind.Unchanged),
    lease: z.strictObject({ owner: process, sourceGeneration: positive, generation: positive }),
    controller: z.strictObject({ launchId: id, generation: positive, process }),
    engine: z.strictObject({ launchId: id, connectionRef: id, generation: positive, process, buildId: id, artifactDigest: digest }), offer }).strict()
    .refine(value => isDeepStrictEqual(value.lease.owner, value.offer.owner) && isDeepStrictEqual(value.engine.process, value.offer.process) &&
      value.engine.generation === value.offer.generation && value.engine.connectionRef === value.offer.connectionRef && value.engine.buildId === value.offer.buildId &&
      value.engine.artifactDigest === value.offer.artifactDigest && value.lease.sourceGeneration > value.offer.sourceGeneration && value.lease.generation > value.offer.leaseGeneration),
]);
export type ManagedPriorScope = z.infer<typeof managedPriorScopeSchema>;
export type ManagedPriorAssertionRequest = z.infer<typeof managedPriorAssertionRequestSchema>;
export type ManagedPriorCaptureResult = z.infer<typeof managedPriorCaptureSchema>;
export type ManagedPriorAssertionResult = z.infer<typeof managedPriorAssertionSchema>;

import { z } from "zod";

/** External deployment effects only. The canonical job lifecycle belongs to self-edit jobs. */
export const SupervisorPhase = {
  Accepted: "accepted", Pending: "effect_pending", Settled: "effect_settled",
  Cancelled: "cancelled", RecoveryRequired: "recovery_required",
} as const;
export type SupervisorPhase = (typeof SupervisorPhase)[keyof typeof SupervisorPhase];

export const SupervisorEffectKind = {
  Drain: "drain", StopOld: "stop_old", Snapshot: "snapshot", Activate: "activate",
  StartNew: "start_new", Check: "check", Rollback: "rollback",
} as const;
export type SupervisorEffectKind = (typeof SupervisorEffectKind)[keyof typeof SupervisorEffectKind];

/** Creation identity is the OS process creation time, never an inferred heartbeat. */
export type SupervisorProcessIdentity = { pid: number; createdAt: string };
export type SupervisorIdentity = { deploymentId: string; jobId: string; attempt: number; leaseGeneration: number };
export type SupervisorRequest = SupervisorIdentity & {
  requestId: string; deadline: number; artifactDigest: string; credentialRef: string;
};
export type SupervisorEffect = {
  identity: SupervisorIdentity; effectId: string; kind: SupervisorEffectKind; deadline: number;
};
export const SupervisorResultKind = { Applied: "applied", Absent: "absent", Unknown: "unknown" } as const;
export type SupervisorEffectResult =
  | { kind: typeof SupervisorResultKind.Applied; process?: SupervisorProcessIdentity }
  | { kind: typeof SupervisorResultKind.Absent }
  | { kind: typeof SupervisorResultKind.Unknown };

type ReceiptBase = {
  receiptId: string; request: SupervisorRequest; revision: number; owner: SupervisorProcessIdentity;
  cancelRequestId: string | null;
};
export type SupervisorReceipt = ReceiptBase & (
  | { phase: typeof SupervisorPhase.Accepted }
  | { phase: typeof SupervisorPhase.Pending; effect: SupervisorEffect }
  | { phase: typeof SupervisorPhase.Settled; effect: SupervisorEffect; result: Exclude<SupervisorEffectResult, { kind: "unknown" }> }
  | { phase: typeof SupervisorPhase.Cancelled }
  | { phase: typeof SupervisorPhase.RecoveryRequired; effect: SupervisorEffect | null }
);

/** No endpoint, token, argv, environment, paths or arbitrary diagnostics cross this boundary. */
export type SupervisorCommand =
  | { kind: "accept"; request: SupervisorRequest }
  | { kind: "query"; identity: SupervisorIdentity }
  | { kind: "cancel"; identity: SupervisorIdentity; requestId: string };

const identifier = z.string().regex(/^[a-zA-Z0-9_.:-]{1,128}$/);
const positive = z.number().int().positive().safe();
const processSchema = z.object({ pid: positive, createdAt: z.string().regex(/^[0-9]{1,24}$/) }).strict();
export const supervisorRequestSchema = z.object({
  deploymentId: identifier, jobId: identifier, attempt: positive, leaseGeneration: positive,
  requestId: identifier, deadline: positive, artifactDigest: z.string().regex(/^[a-f0-9]{64}$/), credentialRef: identifier,
}).strict();
const identitySchema = z.object({ deploymentId: identifier, jobId: identifier, attempt: positive, leaseGeneration: positive }).strict();
export const supervisorEffectSchema = z.object({ identity: identitySchema, effectId: identifier, kind: z.enum(SupervisorEffectKind), deadline: positive }).strict();
export const supervisorResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal(SupervisorResultKind.Applied), process: processSchema.optional() }).strict(),
  z.object({ kind: z.literal(SupervisorResultKind.Absent) }).strict(),
  z.object({ kind: z.literal(SupervisorResultKind.Unknown) }).strict(),
]);
const baseSchema = z.object({ receiptId: identifier, request: supervisorRequestSchema, revision: positive, owner: processSchema, cancelRequestId: identifier.nullable() });
export const supervisorReceiptSchema = z.discriminatedUnion("phase", [
  baseSchema.extend({ phase: z.literal(SupervisorPhase.Accepted) }).strict(),
  baseSchema.extend({ phase: z.literal(SupervisorPhase.Pending), effect: supervisorEffectSchema }).strict(),
  baseSchema.extend({ phase: z.literal(SupervisorPhase.Settled), effect: supervisorEffectSchema, result: z.union([
    z.object({ kind: z.literal(SupervisorResultKind.Applied), process: processSchema.optional() }).strict(),
    z.object({ kind: z.literal(SupervisorResultKind.Absent) }).strict(),
  ]) }).strict(),
  baseSchema.extend({ phase: z.literal(SupervisorPhase.Cancelled) }).strict(),
  baseSchema.extend({ phase: z.literal(SupervisorPhase.RecoveryRequired), effect: supervisorEffectSchema.nullable() }).strict(),
]);

export function sameSupervisorIdentity(a: SupervisorIdentity, b: SupervisorIdentity): boolean {
  return a.deploymentId === b.deploymentId && a.jobId === b.jobId && a.attempt === b.attempt && a.leaseGeneration === b.leaseGeneration;
}

/** Managed activation is deliberately unavailable until S6/S7 native acceptance is reviewed. */
export const MANAGED_SUPERVISOR_ENABLED = false;

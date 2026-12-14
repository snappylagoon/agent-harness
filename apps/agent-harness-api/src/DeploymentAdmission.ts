/** Local process admission. Only the trusted private launcher can release probation; no public RPC does so. */
import { z } from "zod";
export const DEPLOYMENT_RECEIPT_ENV = "AGENT_HARNESS_DEPLOYMENT_RECEIPT";
export const DEPLOYMENT_GENERATION_ENV = "AGENT_HARNESS_DEPLOYMENT_GENERATION";
export const DEPLOYMENT_BOOTSTRAP_ENV = "AGENT_HARNESS_DEPLOYMENT_BOOTSTRAP";
export const DeploymentPurpose = { Job: "job", Bootstrap: "bootstrap" } as const;
export const DeploymentAdmissionPhase = { Probation: "probation", Opening: "opening", Open: "open", Frozen: "frozen" } as const;
export type DeploymentContinuity = { generation: number; sessionId: string; cursor: number };
const continuitySchema = z.object({ generation: z.number().int().positive().safe(), sessionId: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/), cursor: z.number().int().nonnegative().safe() }).strict();
const VerificationPhase = { Pending: "pending", Proved: "proved", Acknowledged: "acknowledged", BootstrapAcknowledged: "bootstrap_acknowledged" } as const;
type Verification = { phase: typeof VerificationPhase.Pending | typeof VerificationPhase.BootstrapAcknowledged } | { phase: typeof VerificationPhase.Proved | typeof VerificationPhase.Acknowledged; proof: DeploymentContinuity };
type DeploymentBinding = { kind: "unmanaged" } | { kind: "managed"; receiptId: string; generation: number; purpose: (typeof DeploymentPurpose)[keyof typeof DeploymentPurpose] };
const READ_METHODS = new Set(["meta.health", "meta.info", "sessions.get", "sessions.transcript", "sessions.agent.history", "turns.list", "turns.get", "approvals.list", "events.read", "events.subscribe", "host.events"]);
type AdmissionState =
  | { phase: typeof DeploymentAdmissionPhase.Probation; verification: Verification }
  | { phase: typeof DeploymentAdmissionPhase.Opening; proof: DeploymentContinuity | null; operation: Promise<void> }
  | { phase: typeof DeploymentAdmissionPhase.Open; proof: DeploymentContinuity | null }
  | { phase: typeof DeploymentAdmissionPhase.Frozen; acceptedUserWrites: boolean };

export class DeploymentAdmission {
  private state: AdmissionState;
  private readonly binding: DeploymentBinding;
  constructor(receiptId: string | null = null, generation: number | null = null, purpose: (typeof DeploymentPurpose)[keyof typeof DeploymentPurpose] = DeploymentPurpose.Job) {
    if (receiptId !== null && !/^[A-Za-z0-9_.:-]{1,128}$/.test(receiptId)) throw new Error("deployment_receipt_invalid");
    if (receiptId !== null && (generation === null || !Number.isSafeInteger(generation) || generation < 1)) throw new Error("deployment_generation_invalid");
    this.binding = receiptId === null ? { kind: "unmanaged" } : { kind: "managed", receiptId, generation: generation!, purpose };
    this.state = receiptId === null ? { phase: DeploymentAdmissionPhase.Open, proof: null } : { phase: DeploymentAdmissionPhase.Probation, verification: { phase: VerificationPhase.Pending } };
  }
  get phase(): AdmissionState["phase"] { return this.state.phase; }
  get acceptedUserWrites(): boolean { return this.state.phase === DeploymentAdmissionPhase.Open || (this.state.phase === DeploymentAdmissionPhase.Frozen && this.state.acceptedUserWrites); }
  get verification(): "pending" | "proved" | "acknowledged" | "unmanaged" {
    if (this.state.phase === DeploymentAdmissionPhase.Probation) return this.state.verification.phase === VerificationPhase.BootstrapAcknowledged ? VerificationPhase.Acknowledged : this.state.verification.phase;
    if (this.state.phase === DeploymentAdmissionPhase.Opening || (this.state.phase === DeploymentAdmissionPhase.Open && (this.state.proof || (this.binding.kind === "managed" && this.binding.purpose === DeploymentPurpose.Bootstrap)))) return VerificationPhase.Acknowledged;
    return this.binding.kind === "unmanaged" ? "unmanaged" : "pending";
  }
  assertReference(receiptId: string, generation: number): void {
    if (this.binding.kind !== "managed" || receiptId !== this.binding.receiptId || generation !== this.binding.generation) throw new Error("deployment_reference_stale");
  }
  permits(method: string): boolean { return this.state.phase === DeploymentAdmissionPhase.Open || READ_METHODS.has(method); }
  freeze(): void { this.state = { phase: DeploymentAdmissionPhase.Frozen, acceptedUserWrites: this.acceptedUserWrites }; }
  assertContext(receiptId: string, proof: DeploymentContinuity): void {
    if (!continuitySchema.safeParse(proof).success || this.binding.kind !== "managed" || this.binding.purpose !== DeploymentPurpose.Job || receiptId !== this.binding.receiptId || proof.generation !== this.binding.generation) throw new Error("deployment_continuity_stale");
  }
  acknowledgeBootstrap(receiptId: string, generation: number): void {
    this.assertReference(receiptId, generation);
    if (this.binding.kind !== "managed" || this.binding.purpose !== DeploymentPurpose.Bootstrap || this.state.phase !== DeploymentAdmissionPhase.Probation) throw new Error("deployment_bootstrap_ack_unavailable");
    this.state = { phase: DeploymentAdmissionPhase.Probation, verification: { phase: VerificationPhase.BootstrapAcknowledged } };
  }
  recordContinuity(receiptId: string, proof: DeploymentContinuity): DeploymentContinuity {
    this.assertContext(receiptId, proof);
    const state = this.state;
    if (state.phase !== DeploymentAdmissionPhase.Probation || state.verification.phase === VerificationPhase.Acknowledged) throw new Error("deployment_probe_unavailable");
    if (state.verification.phase === VerificationPhase.Proved && (proof.sessionId !== state.verification.proof.sessionId || proof.cursor < state.verification.proof.cursor)) throw new Error("deployment_continuity_stale");
    this.state = { ...state, verification: { phase: VerificationPhase.Proved, proof: { ...proof } } };
    return { ...proof };
  }
  acknowledge(receiptId: string, proof: DeploymentContinuity): DeploymentContinuity {
    this.assertContext(receiptId, proof);
    const state = this.state;
    const saved = state.phase === DeploymentAdmissionPhase.Probation && "proof" in state.verification ? state.verification.proof : state.phase === DeploymentAdmissionPhase.Open || state.phase === DeploymentAdmissionPhase.Opening ? state.proof : null;
    if (!saved || saved.generation !== proof.generation || saved.sessionId !== proof.sessionId || saved.cursor !== proof.cursor) throw new Error("deployment_ack_unproven");
    if (state.phase === DeploymentAdmissionPhase.Probation) this.state = { ...state, verification: { phase: VerificationPhase.Acknowledged, proof: { ...proof } } };
    return { ...proof };
  }
  release(receiptId: string, start: () => Promise<void>): Promise<void> {
    const state = this.state;
    if (this.binding.kind !== "managed" || this.binding.receiptId !== receiptId) return Promise.reject(new Error("deployment_receipt_stale"));
    if (state.phase === DeploymentAdmissionPhase.Open) return Promise.resolve();
    if (state.phase === DeploymentAdmissionPhase.Opening) return state.operation;
    if (state.phase !== DeploymentAdmissionPhase.Probation) return Promise.reject(new Error("deployment_admission_frozen"));
    if (state.verification.phase !== VerificationPhase.Acknowledged && state.verification.phase !== VerificationPhase.BootstrapAcknowledged) return Promise.reject(new Error("deployment_ack_required"));
    const opening = { phase: DeploymentAdmissionPhase.Opening, proof: "proof" in state.verification ? state.verification.proof : null, operation: Promise.resolve() } satisfies AdmissionState;
    this.state = opening;
    opening.operation = (async () => {
      try {
        await start();
        if (this.state !== opening) throw new Error("deployment_release_stale");
        this.state = { phase: DeploymentAdmissionPhase.Open, proof: opening.proof };
      } catch (error) {
        if (this.state === opening) this.freeze();
        throw error;
      }
    })();
    return opening.operation;
  }
}

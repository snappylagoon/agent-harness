import { randomUUID } from "node:crypto";
import {
  SupervisorEffectKind, SupervisorPhase, SupervisorResultKind, sameSupervisorIdentity,
  supervisorRequestSchema, supervisorEffectSchema, supervisorResultSchema,
} from "./SupervisorContract";
import type {
  SupervisorEffect, SupervisorEffectResult, SupervisorIdentity, SupervisorProcessIdentity, SupervisorReceipt, SupervisorRequest,
} from "./SupervisorContract";
import type { SupervisorJournal } from "./SupervisorJournal";

export type SupervisorPorts = {
  now: () => number;
  /** Must prove the native exclusive deployment handle is still owned. */
  assertLease: () => void;
  execute: (request: SupervisorRequest, effect: SupervisorEffect, signal: AbortSignal) => Promise<SupervisorEffectResult>;
  /** Inspect durable artifact/process identities. Never repeat an unobserved spawn. */
  reconcile: (request: SupervisorRequest, effect: SupervisorEffect, signal: AbortSignal) => Promise<SupervisorEffectResult>;
};

const NEXT: Partial<Record<SupervisorEffectKind, SupervisorEffectKind>> = {
  [SupervisorEffectKind.Drain]: SupervisorEffectKind.StopOld,
  [SupervisorEffectKind.StopOld]: SupervisorEffectKind.Snapshot,
  [SupervisorEffectKind.Snapshot]: SupervisorEffectKind.Activate,
  [SupervisorEffectKind.Activate]: SupervisorEffectKind.StartNew,
  [SupervisorEffectKind.StartNew]: SupervisorEffectKind.Check,
};
function terminal(receipt: SupervisorReceipt): boolean {
  return receipt.phase === SupervisorPhase.Cancelled || (receipt.phase === SupervisorPhase.Settled && receipt.result.kind === SupervisorResultKind.Applied &&
    (receipt.effect.kind === SupervisorEffectKind.Check || receipt.effect.kind === SupervisorEffectKind.Rollback));
}

/**
 * External effect owner, not a second job reducer. Transitions:
 * empty -> accepted -> pending(intent flushed) -> settled(result flushed);
 * pending after restart -> reconcile -> settled | recovery_required;
 * accepted -> cancelled; cancellation after effects -> rollback -> cancelled | recovery_required.
 * Unknown results retain the fence. No deadline or health timeout proves process exit.
 */
export class SelfEditSupervisor {
  private busy = false;
  private readonly owner: Readonly<SupervisorProcessIdentity>;
  constructor(private readonly journal: SupervisorJournal, owner: SupervisorProcessIdentity, private readonly ports: SupervisorPorts) {
    this.owner = Object.freeze({ ...owner });
  }

  query(identity: SupervisorIdentity): SupervisorReceipt | null {
    return this.journal.history.findLast((receipt) => sameSupervisorIdentity(receipt.request, identity)) ?? null;
  }

  accept(request: SupervisorRequest): SupervisorReceipt {
    this.ports.assertLease();
    const parsed = supervisorRequestSchema.safeParse(request);
    if (!parsed.success) throw new Error("supervisor_invalid_request");
    request = parsed.data;
    const current = this.journal.latest;
    const previous = this.query(request);
    if (previous) {
      if (JSON.stringify(previous.request) !== JSON.stringify(request)) throw new Error("supervisor_deployment_busy");
      return previous;
    }
    if (current && (!terminal(current) || request.deploymentId !== current.request.deploymentId || request.leaseGeneration <= current.request.leaseGeneration)) throw new Error("supervisor_deployment_busy");
    if (request.deadline <= this.ports.now()) throw new Error("supervisor_invalid_request");
    return this.persist({ receiptId: randomUUID(), request: { ...request }, revision: 1, owner: this.owner, cancelRequestId: null, phase: SupervisorPhase.Accepted });
  }

  cancel(identity: SupervisorIdentity, requestId: string): SupervisorReceipt {
    this.ports.assertLease();
    if (!/^[a-zA-Z0-9_.:-]{1,128}$/.test(requestId)) throw new Error("supervisor_invalid_request");
    const current = this.query(identity);
    if (!current) throw new Error("supervisor_not_accepted");
    if (current.cancelRequestId || terminal(current)) return current;
    if (!sameSupervisorIdentity(this.required().request, identity)) throw new Error("supervisor_stale_identity");
    return this.persist({ ...current, cancelRequestId: requestId,
      ...(current.phase === SupervisorPhase.Accepted ? { phase: SupervisorPhase.Cancelled } : {}) } as SupervisorReceipt);
  }

  async recover(): Promise<SupervisorReceipt> {
    return this.exclusive(async () => {
      const current = this.required();
      if (current.phase !== SupervisorPhase.Pending) return current;
      return this.settle(current, await this.bounded(current, true));
    });
  }

  async run(effect: SupervisorEffect): Promise<SupervisorReceipt> {
    const parsed = supervisorEffectSchema.safeParse(effect);
    if (!parsed.success) throw new Error("supervisor_invalid_effect");
    effect = parsed.data;
    return this.exclusive(async () => {
      const current = this.required();
      if (!sameSupervisorIdentity(effect.identity, current.request)) throw new Error("supervisor_stale_identity");
      const previous = this.journal.history.find((receipt) => sameSupervisorIdentity(receipt.request, current.request) && "effect" in receipt && receipt.effect?.effectId === effect.effectId);
      if (previous) {
        if (!("effect" in previous) || JSON.stringify(previous.effect) !== JSON.stringify(effect)) throw new Error("supervisor_effect_conflict");
        return current;
      }
      if (current.phase === SupervisorPhase.Pending || current.phase === SupervisorPhase.RecoveryRequired || current.phase === SupervisorPhase.Cancelled) {
        throw new Error("supervisor_reconciliation_required");
      }
      const expected = current.cancelRequestId ? SupervisorEffectKind.Rollback : current.phase === SupervisorPhase.Accepted
        ? SupervisorEffectKind.Drain : current.result.kind === SupervisorResultKind.Applied ? NEXT[current.effect.kind] : SupervisorEffectKind.Rollback;
      if (effect.kind !== expected || effect.deadline > current.request.deadline || effect.deadline <= this.ports.now() ||
        effect.deadline - this.ports.now() > 120_000) throw new Error("supervisor_illegal_effect");
      const { receiptId, request, revision, owner, cancelRequestId } = current;
      const pending = this.persist({ receiptId, request, revision, owner, cancelRequestId, phase: SupervisorPhase.Pending, effect: { ...effect } });
      return this.settle(pending, await this.bounded(pending, false));
    });
  }

  private required(): SupervisorReceipt {
    this.ports.assertLease();
    const current = this.journal.latest;
    if (!current) throw new Error("supervisor_not_accepted");
    return current;
  }
  private persist(receipt: SupervisorReceipt): SupervisorReceipt {
    this.ports.assertLease();
    const next = { ...receipt, owner: this.owner, revision: (this.journal.latest?.revision ?? 0) + 1 };
    this.journal.append(next);
    return structuredClone(next);
  }
  private settle(pending: SupervisorReceipt, result: SupervisorEffectResult): SupervisorReceipt {
    if (pending.phase !== SupervisorPhase.Pending) throw new Error("supervisor_illegal_effect");
    const latest = this.required();
    const common = { receiptId: pending.receiptId, request: pending.request, revision: pending.revision, owner: pending.owner, cancelRequestId: latest.cancelRequestId };
    const parsed = supervisorResultSchema.safeParse(result);
    if (!parsed.success || result.kind === SupervisorResultKind.Unknown || (pending.effect.kind === SupervisorEffectKind.StartNew && result.kind === SupervisorResultKind.Applied && !result.process)) return this.persist({ ...common, phase: SupervisorPhase.RecoveryRequired, effect: pending.effect });
    if (pending.effect.kind === SupervisorEffectKind.Rollback && result.kind === SupervisorResultKind.Applied && latest.cancelRequestId) {
      return this.persist({ ...common, phase: SupervisorPhase.Cancelled });
    }
    return this.persist({ ...common, phase: SupervisorPhase.Settled, effect: pending.effect, result });
  }
  private async bounded(pending: SupervisorReceipt, recovering: boolean): Promise<SupervisorEffectResult> {
    if (pending.phase !== SupervisorPhase.Pending) throw new Error("supervisor_illegal_effect");
    const remaining = Math.min(120_000, Math.min(pending.effect.deadline, pending.request.deadline) - this.ports.now());
    if (remaining <= 0) return { kind: SupervisorResultKind.Unknown };
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        (recovering ? this.ports.reconcile : this.ports.execute)(pending.request, pending.effect, controller.signal),
        new Promise<SupervisorEffectResult>((resolve) => {
          timer = setTimeout(() => { controller.abort(); resolve({ kind: SupervisorResultKind.Unknown }); }, remaining);
        }),
      ]);
    } catch { return { kind: SupervisorResultKind.Unknown }; }
    finally { clearTimeout(timer); }
  }
  private async exclusive(action: () => Promise<SupervisorReceipt>): Promise<SupervisorReceipt> {
    if (this.busy) throw new Error("supervisor_effect_busy");
    this.busy = true;
    try { return await action(); } finally { this.busy = false; }
  }
}

import { SupervisorEffectKind, SupervisorPhase, SupervisorResultKind } from "./SupervisorContract";
import type { SupervisorReceipt } from "./SupervisorContract";
import type { SelfEditSupervisor } from "./Supervisor";
import type { SupervisorJournal } from "./SupervisorJournal";

export const SupervisorRecoveryKind = { None: "none", Resumed: "resumed", RecoveryRequired: "recovery_required", Quarantined: "quarantined" } as const;
export type SupervisorRecoveryResult = { kind: typeof SupervisorRecoveryKind.None | typeof SupervisorRecoveryKind.Resumed | typeof SupervisorRecoveryKind.RecoveryRequired; receipt: SupervisorReceipt | null }
  | { kind: typeof SupervisorRecoveryKind.Quarantined; reason: "supervisor_journal_torn" | "supervisor_journal_corrupt" };
export type SupervisorRecoveryInput = {
  journal: {
    /** Opens (and verifies) the journal. A torn or corrupt tail throws; nothing is truncated. */
    open: () => SupervisorJournal;
    /** Preserves the damaged journal (receipt/rename) before any engine start. Throwing keeps the fence closed. */
    quarantine: (reason: "supervisor_journal_torn" | "supervisor_journal_corrupt") => void;
  };
  supervisor: (journal: SupervisorJournal) => SelfEditSupervisor;
  lease: { assert: () => void };
  now: () => number;
};
const MAX_EFFECT_MS = 120_000;
const isTerminal = (r: SupervisorReceipt) => r.phase === SupervisorPhase.Cancelled || (r.phase === SupervisorPhase.Settled &&
  r.result.kind === SupervisorResultKind.Applied && (r.effect.kind === SupervisorEffectKind.Check || r.effect.kind === SupervisorEffectKind.Rollback));

/**
 * Runs before any engine start. open -> (torn|corrupt => quarantine, fail closed) -> latest receipt:
 * none -> none; terminal -> none (left alone); effect_pending -> supervisor.recover() (reconcile ports only, never a respawn) ->
 * resumed | recovery_required; recovery_required -> recovery_required; settled|pending-resolved with a cancel request -> rollback -> resumed | recovery_required;
 * accepted / settled without cancel -> none (the Driver continues the sequence).
 */
export async function recoverSupervisorOnStart(input: SupervisorRecoveryInput): Promise<SupervisorRecoveryResult> {
  input.lease.assert();
  let journal: SupervisorJournal;
  try { journal = input.journal.open(); } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message !== "supervisor_journal_torn" && message !== "supervisor_journal_corrupt") throw error;
    input.journal.quarantine(message);
    return { kind: SupervisorRecoveryKind.Quarantined, reason: message };
  }
  const supervisor = input.supervisor(journal);
  let latest = journal.latest, resumed = false;
  if (!latest || isTerminal(latest)) return { kind: SupervisorRecoveryKind.None, receipt: latest };
  if (latest.phase === SupervisorPhase.Pending) { latest = await supervisor.recover(); resumed = true; }
  if (latest.phase === SupervisorPhase.RecoveryRequired) return { kind: SupervisorRecoveryKind.RecoveryRequired, receipt: latest };
  if (latest.cancelRequestId && !isTerminal(latest)) {
    const deadline = Math.min(latest.request.deadline, input.now() + MAX_EFFECT_MS);
    latest = await supervisor.run({ identity: { deploymentId: latest.request.deploymentId, jobId: latest.request.jobId, attempt: latest.request.attempt,
      leaseGeneration: latest.request.leaseGeneration }, effectId: `rollback:${latest.receiptId}:${latest.revision}`, kind: SupervisorEffectKind.Rollback, deadline });
    resumed = true;
    if (latest.phase === SupervisorPhase.RecoveryRequired) return { kind: SupervisorRecoveryKind.RecoveryRequired, receipt: latest };
  }
  return { kind: resumed ? SupervisorRecoveryKind.Resumed : SupervisorRecoveryKind.None, receipt: latest };
}

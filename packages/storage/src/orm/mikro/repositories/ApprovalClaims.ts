
import { EventActorKind, EventType } from "@agent-harness/event-bus";
import {
  ApprovalClaimStep,
  type ApprovalClaimOutcome,
  type IApprovalClaimRepository,
  type SessionApprovalClaim,
  approvalClaimState,
  approvalClaimStep,
  newSessionApprovalClaim,
} from "@agent-harness/sessions";
import { SessionApprovalAskEntity, SessionApprovalClaimEntity } from "../Entities";
import { type MikroUnit, isBusy } from "../Unit";
import { emitEvent } from "./Emit";
import { savepoint } from "./Support";

const ATTEMPTS = 50;
const WAIT_MS = 10;

export class MikroApprovalClaimRepository implements IApprovalClaimRepository {
  constructor(private readonly unit: MikroUnit) {}

  async get(approvalId: string): Promise<SessionApprovalClaim | null> {
    return await this.unit.one<SessionApprovalClaim>(SessionApprovalClaimEntity, { approvalId });
  }

  async claim(
    approvalId: string,
    person: string,
    now: Date,
    expiresAt: Date,
  ): Promise<{ readonly outcome: ApprovalClaimOutcome; readonly claim: SessionApprovalClaim }> {
    const fresh = newSessionApprovalClaim({ approvalId, claimedBy: person, claimedAt: now, expiresAt });
    let current = await this.get(approvalId);
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      if (current === null) {
        if (await this.insertOnce(fresh)) {
          await this.announce(EventType.ApprovalClaimed, approvalId, person);
          return { outcome: "claimed", claim: fresh };
        }
        current = await this.get(approvalId);
        if (current === null) {
          await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
        }
        continue;
      }
      const step = approvalClaimStep(approvalClaimState(current, now), person);
      if (step === ApprovalClaimStep.Refuse) {
        return { outcome: "taken", claim: current };
      }
      const where =
        step === ApprovalClaimStep.Refresh
          ? { approvalId, claimedBy: person }
          : { approvalId, claimedBy: current.claimedBy, expiresAt: current.expiresAt };
      const data = step === ApprovalClaimStep.Refresh ? { expiresAt } : { claimedBy: person, claimedAt: now, expiresAt };
      if ((await this.unit.race(SessionApprovalClaimEntity, where, data)) > 0) {
        if (step === ApprovalClaimStep.Take) {
          await this.announce(EventType.ApprovalClaimed, approvalId, person);
          return { outcome: "claimed", claim: fresh };
        }
        return { outcome: "refreshed", claim: { ...current, expiresAt } };
      }
      current = await this.get(approvalId);
    }
    const holder = await this.get(approvalId);
    if (holder === null) {
      throw new Error(`approval ${approvalId}: the claim could not be written`);
    }
    return { outcome: "taken", claim: holder };
  }

  async release(approvalId: string, person: string): Promise<boolean> {
    const removed = await this.unit.delete(SessionApprovalClaimEntity, { approvalId, claimedBy: person });
    if (removed === 0) {
      return false;
    }
    await this.announce(EventType.ApprovalReleased, approvalId, person);
    return true;
  }

  async ofApprovals(approvalIds: readonly string[]): Promise<readonly SessionApprovalClaim[]> {
    if (approvalIds.length === 0) {
      return [];
    }
    return await this.unit.rows<SessionApprovalClaim>(SessionApprovalClaimEntity, { approvalId: { $in: [...approvalIds] } });
  }

  async deleteOf(approvalId: string): Promise<void> {
    await this.unit.delete(SessionApprovalClaimEntity, { approvalId });
  }

  private async insertOnce(claim: SessionApprovalClaim): Promise<boolean> {
    try {
      await savepoint(this.unit, async () => await this.unit.insert(SessionApprovalClaimEntity, claim));
    } catch (error) {
      if (isBusy(error)) {
        return false;
      }
      if ((await this.get(claim.approvalId)) === null) {
        throw error;
      }
      return false;
    }
    return true;
  }

  private async announce(type: typeof EventType.ApprovalClaimed | typeof EventType.ApprovalReleased, approvalId: string, person: string): Promise<void> {
    const ask = await this.unit.one<{ rootSessionId: string }>(SessionApprovalAskEntity, { id: approvalId });
    await emitEvent(
      this.unit,
      type,
      approvalId,
      { approval_id: approvalId, session_id: ask?.rootSessionId ?? null },
      { actor: { id: person, kind: EventActorKind.Person } },
    );
  }
}

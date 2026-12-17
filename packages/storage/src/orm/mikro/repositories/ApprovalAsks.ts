/**
 * `MikroSessionApprovalAskRepository`: `ISessionApprovalAskRepository` over MikroORM (all methods).
 *
 * `close` is one conditional `UPDATE` whose row count says who won, so two answerers that race get one `true` between them.
 */

import { type SessionApprovalAsk, SessionApprovalState } from "@agent-harness/sessions";
import type { ISessionApprovalAskRepository } from "@agent-harness/sessions/repositories/ApprovalAsks";
import { EventType } from "@agent-harness/event-bus";
import { EventActorKind } from "@agent-harness/event-bus";
import { SessionApprovalAskEntity, SessionApprovalClaimEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";
import { inList, select, without } from "./Support";

const KIND = "approval_ask";

export class MikroSessionApprovalAskRepository implements ISessionApprovalAskRepository {
  constructor(private readonly unit: MikroUnit) {}

  private async row(id: string): Promise<SessionApprovalAsk | null> {
    return await this.unit.one<SessionApprovalAsk>(SessionApprovalAskEntity, { id });
  }

  async add(ask: SessionApprovalAsk): Promise<void> {
    await this.unit.insert(SessionApprovalAskEntity, ask);
    await emitEvent(this.unit, EventType.ApprovalAsked, ask.id, { approval_id: ask.id, session_id: ask.rootSessionId, tool: ask.tool });
    this.unit.remember(KIND, ask.id, ask);
  }

  async get(id: string): Promise<SessionApprovalAsk | null> {
    const found = await this.row(id);
    return found === null ? null : this.unit.remember(KIND, id, found);
  }

  async save(ask: SessionApprovalAsk): Promise<void> {
    await this.unit.update(SessionApprovalAskEntity, { id: ask.id }, without(ask, "id"));
    this.unit.remember(KIND, ask.id, ask);
  }

  async ofRoot(
    rootSessionId: string,
    options: { readonly states?: readonly SessionApprovalState[]; readonly askId?: string } = {},
  ): Promise<readonly SessionApprovalAsk[]> {
    const states = options.states ?? [];
    return await this.unit.rows<SessionApprovalAsk>(
      SessionApprovalAskEntity,
      {
        rootSessionId,
        ...(states.length > 0 ? { state: { $in: [...states] } } : {}),
        ...(options.askId !== undefined ? { askId: options.askId } : {}),
      },
      { orderBy: { createdAt: "asc" } },
    );
  }

  async pendingOf(raisedSessionId: string): Promise<readonly SessionApprovalAsk[]> {
    return await this.unit.rows<SessionApprovalAsk>(
      SessionApprovalAskEntity,
      { raisedSessionId, state: SessionApprovalState.Pending },
      { orderBy: { createdAt: "asc" } },
    );
  }

  async pendingCounts(raisedSessionIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    if (raisedSessionIds.length === 0) {
      return new Map();
    }
    const rows = await select<{ raised: string; n: number | string }>(
      this.unit,
      `select raised_session_id as raised, count(*) as n from session_approval_asks where state = ? and ${inList("raised_session_id", raisedSessionIds).text} group by raised_session_id`,
      [SessionApprovalState.Pending, ...raisedSessionIds],
    );
    return new Map(rows.map((row) => [row.raised, Number(row.n)] as const));
  }

  async pending(options: { readonly limit?: number } = {}): Promise<readonly SessionApprovalAsk[]> {
    return await this.unit.rows<SessionApprovalAsk>(
      SessionApprovalAskEntity,
      { state: SessionApprovalState.Pending },
      { orderBy: { createdAt: "asc" }, limit: options.limit ?? 1000 },
    );
  }

  async close(
    id: string,
    end: {
      readonly state: SessionApprovalState;
      readonly answer?: Record<string, unknown> | null;
      readonly answeredBy?: string | null;
      readonly at: Date;
    },
  ): Promise<boolean> {
    const changed = await this.unit.race(
      SessionApprovalAskEntity,
      { id, state: SessionApprovalState.Pending },
      { state: end.state, answer: end.answer ?? null, answeredBy: end.answeredBy ?? null, answeredAt: end.at },
    );
    const happened = changed > 0;
    if (happened) {
      const ask = await this.row(id);
      this.unit.refresh(KIND, id, ask);
      // a settled ask has no claim: the row goes in the same unit
      await this.unit.delete(SessionApprovalClaimEntity, { approvalId: id });
      if (ask !== null) {
        const by = end.answeredBy ?? null;
        await emitEvent(
          this.unit,
          EventType.ApprovalSettled,
          id,
          { approval_id: id, session_id: ask.rootSessionId, tool: ask.tool, decision: end.state },
          by === null ? undefined : { actor: { id: by, kind: EventActorKind.Person } },
        );
      }
    }
    return happened;
  }
}

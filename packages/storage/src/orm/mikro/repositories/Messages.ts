
import { AiRole } from "@agent-harness/core/Authoring";
import { jsonKey } from "./Support";
import type { SessionMessage } from "@agent-harness/sessions";
import type { ISessionMessageRepository } from "@agent-harness/sessions/repositories/Messages";
import { SessionMessageEntity } from "../Entities";
import { inClauses, rawRowMapper, rawRowsOfClauses, rawRowsOfTurns } from "../RawRows";
import type { MikroUnit } from "../Unit";

export class MikroSessionMessageRepository implements ISessionMessageRepository {
  constructor(private readonly unit: MikroUnit) {}

  async append(message: SessionMessage): Promise<void> {
    message.createdAt ??= this.unit.now();
    await this.unit.insert(SessionMessageEntity, message);
  }

  async get(turnId: string, messageId: string): Promise<SessionMessage | null> {
    return await this.unit.one<SessionMessage>(SessionMessageEntity, { turnId, id: messageId });
  }

  async ofTurns(turnIds: readonly string[]): Promise<readonly SessionMessage[]> {
    if (turnIds.length === 0) {
      return [];
    }
    const rows = await this.unit.use(async (em) => await rawRowsOfTurns<SessionMessage>(em, rawRowMapper<SessionMessage>(em, SessionMessageEntity), turnIds, '"turn_id", "sequence"'));
    const place = new Map(turnIds.map((turnId, index) => [turnId, index] as const));
    return rows.sort((a, b) => (place.get(a.turnId) ?? 0) - (place.get(b.turnId) ?? 0) || a.sequence - b.sequence);
  }

  async firstUserOfTurns(turnIds: readonly string[]): Promise<readonly SessionMessage[]> {
    const role = jsonKey(this.unit.dialect, "message", "role");
    return await this.selected(turnIds.map((turnId) => ({
      where: `"turn_id" = ? and ${role} = ? order by "sequence" asc limit 1`,
      params: [turnId, AiRole.USER.value],
    })), 100);
  }

  async newestOfTurns(turns: readonly { readonly turnId: string; readonly before: number | null }[], limit: number): Promise<readonly SessionMessage[]> {
    // One `order by ... limit` per turn walks the (turn_id, sequence) index, whatever the turn holds.
    return await this.selected(turns.map((one) => ({
      where: `"turn_id" = ?${one.before === null ? "" : ' and "sequence" < ?'} order by "sequence" desc limit ?`,
      params: one.before === null ? [one.turnId, limit] : [one.turnId, one.before, limit],
    })), 100);
  }

  async bySequences(turns: readonly { readonly turnId: string; readonly sequences: readonly number[] }[]): Promise<readonly SessionMessage[]> {
    return await this.selected(turns.flatMap((one) => inClauses(one.turnId, "sequence", one.sequences)), 50);
  }

  async byIds(turns: readonly { readonly turnId: string; readonly ids: readonly string[] }[]): Promise<readonly SessionMessage[]> {
    return await this.selected(turns.flatMap((one) => inClauses(one.turnId, "id", one.ids)), 50);
  }

  async mentioning(turnIds: readonly string[], needles: readonly string[]): Promise<readonly SessionMessage[]> {
    const like = needles.map(() => '"message" like ?').join(" or ");
    return await this.selected(turnIds.map((turnId) => ({ where: `"turn_id" = ? and (${like})`, params: [turnId, ...needles.map((needle) => `%${needle}%`)] })), 100);
  }

  private async selected(clauses: readonly { readonly where: string; readonly params: readonly unknown[] }[], size: number): Promise<SessionMessage[]> {
    if (clauses.length === 0) {
      return [];
    }
    const rows = await this.unit.use(async (em) => await rawRowsOfClauses<SessionMessage>(em, rawRowMapper<SessionMessage>(em, SessionMessageEntity), clauses, size));
    return rows.sort((a, b) => (a.turnId < b.turnId ? -1 : a.turnId > b.turnId ? 1 : a.sequence - b.sequence));
  }

  async turnsOf(messageIds: readonly string[]): Promise<readonly string[]> {
    if (messageIds.length === 0) {
      return [];
    }
    const rows = await this.unit.rows<Pick<SessionMessage, "turnId">>(SessionMessageEntity, { id: { $in: [...messageIds] } }, { fields: ["turnId"] });
    return [...new Set(rows.map((row) => row.turnId))];
  }

  async count(turnId: string): Promise<number> {
    return await this.unit.count(SessionMessageEntity, { turnId });
  }
}

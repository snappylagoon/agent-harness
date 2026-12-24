
import type { SessionMessage } from "@agent-harness/sessions";
import type { ISessionMessageRepository } from "@agent-harness/sessions/repositories/Messages";
import { SessionMessageEntity } from "../Entities";
import { rawRowMapper, rawRowsOfTurns } from "../RawRows";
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

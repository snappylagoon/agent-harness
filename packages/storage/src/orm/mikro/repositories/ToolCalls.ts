
import type { SessionToolCall } from "@agent-harness/sessions";
import type { ISessionToolCallRepository } from "@agent-harness/sessions/repositories/ToolCalls";
import { AiToolCallState } from "@agent-harness/agent/ToolAuthorization";
import { aiToolCallStateTerminal } from "@agent-harness/agent";
import { SessionToolCallEntity } from "../Entities";
import { inClauses, rawRowMapper, rawRowsOfClauses, rawRowsOfTurn, rawRowsOfTurns } from "../RawRows";
import type { MikroUnit } from "../Unit";
import { without } from "./Support";

export class MikroSessionToolCallRepository implements ISessionToolCallRepository {
  constructor(private readonly unit: MikroUnit) {}

  async get(turnId: string, callId: string): Promise<SessionToolCall | null> {
    return await this.unit.one<SessionToolCall>(SessionToolCallEntity, { turnId, callId });
  }

  async ofTurn(turnId: string): Promise<readonly SessionToolCall[]> {
    return await this.unit.use(async (em) => await rawRowsOfTurn<SessionToolCall>(em, rawRowMapper<SessionToolCall>(em, SessionToolCallEntity), turnId, '"call_id"'));
  }

  async byToolUseIds(turnId: string, toolUseIds: readonly string[]): Promise<readonly SessionToolCall[]> {
    if (toolUseIds.length === 0) {
      return [];
    }
    return await this.unit.rows<SessionToolCall>(SessionToolCallEntity, { turnId, toolUseId: { $in: [...toolUseIds] } }, { orderBy: { callId: "asc" } });
  }

  async ofTurns(turnIds: readonly string[], state?: SessionToolCall["state"]): Promise<readonly SessionToolCall[]> {
    if (turnIds.length === 0) {
      return [];
    }
    if (state !== undefined) {
      return await this.unit.rows<SessionToolCall>(SessionToolCallEntity, {
        turnId: { $in: [...turnIds] }, state,
      }, { orderBy: { turnId: "asc", callId: "asc" } });
    }
    const rows = await this.unit.use(async (em) => await rawRowsOfTurns<SessionToolCall>(em, rawRowMapper<SessionToolCall>(em, SessionToolCallEntity), turnIds, '"turn_id", "call_id"'));
    const place = new Map(turnIds.map((turnId, index) => [turnId, index] as const));
    return rows.sort((a, b) => (place.get(a.turnId) ?? 0) - (place.get(b.turnId) ?? 0) || (a.callId < b.callId ? -1 : a.callId > b.callId ? 1 : 0));
  }

  async byToolUseIdsOfTurns(turns: readonly { readonly turnId: string; readonly ids: readonly string[] }[]): Promise<readonly SessionToolCall[]> {
    const clauses = turns.flatMap((one) => inClauses(one.turnId, "tool_use_id", one.ids));
    if (clauses.length === 0) {
      return [];
    }
    return await this.unit.use(async (em) => await rawRowsOfClauses<SessionToolCall>(em, rawRowMapper<SessionToolCall>(em, SessionToolCallEntity), clauses, 50));
  }

  async byParkedToken(token: string): Promise<SessionToolCall | null> {
    return await this.unit.one<SessionToolCall>(SessionToolCallEntity, { parkedToken: token });
  }

  async add(call: SessionToolCall): Promise<void> {
    await this.unit.insert(SessionToolCallEntity, call);
  }

  async save(call: SessionToolCall): Promise<void> {
    await this.unit.update(SessionToolCallEntity, { turnId: call.turnId, callId: call.callId }, without(call, "turnId", "callId"));
  }

  async overdue(now: Date, options: { readonly limit: number }): Promise<readonly SessionToolCall[]> {
    const open = Object.values(AiToolCallState).filter((state) => !aiToolCallStateTerminal(state));
    return await this.unit.rows<SessionToolCall>(
      SessionToolCallEntity,
      { state: { $in: open }, deadline: { $ne: null, $lte: now } },
      { orderBy: { deadline: "asc" }, limit: options.limit },
    );
  }
}

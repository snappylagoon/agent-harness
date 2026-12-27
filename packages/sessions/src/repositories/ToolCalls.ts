import type { SessionToolCall } from "../records";

export interface ISessionToolCallRepository {
  get(turnId: string, callId: string): Promise<SessionToolCall | null>;

  ofTurn(turnId: string): Promise<readonly SessionToolCall[]>;

  /** The calls of one turn with these tool use ids (others are ignored); no messages are read. */
  byToolUseIds(turnId: string, toolUseIds: readonly string[]): Promise<readonly SessionToolCall[]>;

  ofTurns(turnIds: readonly string[], state?: SessionToolCall["state"]): Promise<readonly SessionToolCall[]>;

  /** The calls of each turn with one of its tool use ids. */
  byToolUseIdsOfTurns(turns: readonly { readonly turnId: string; readonly ids: readonly string[] }[]): Promise<readonly SessionToolCall[]>;

  byParkedToken(token: string): Promise<SessionToolCall | null>;

  add(call: SessionToolCall): Promise<void>;

  save(call: SessionToolCall): Promise<void>;

  overdue(now: Date, options: { readonly limit: number }): Promise<readonly SessionToolCall[]>;
}

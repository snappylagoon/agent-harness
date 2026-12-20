import type { SessionToolCall } from "../records";

export interface ISessionToolCallRepository {
  get(turnId: string, callId: string): Promise<SessionToolCall | null>;

  ofTurn(turnId: string): Promise<readonly SessionToolCall[]>;

  ofTurns(turnIds: readonly string[]): Promise<readonly SessionToolCall[]>;

  byParkedToken(token: string): Promise<SessionToolCall | null>;

  add(call: SessionToolCall): Promise<void>;

  save(call: SessionToolCall): Promise<void>;

  overdue(now: Date, options: { readonly limit: number }): Promise<readonly SessionToolCall[]>;
}

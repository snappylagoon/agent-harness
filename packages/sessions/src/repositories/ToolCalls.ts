import type { SessionToolCall } from "../records";

/** `ISessionToolCallRepository`: calls in flight, the one thing that mutates, through `sessionToolCallApply`. */
export interface ISessionToolCallRepository {
  get(turnId: string, callId: string): Promise<SessionToolCall | null>;

  ofTurn(turnId: string): Promise<readonly SessionToolCall[]>;

  /** `ofTurn` of each of these turns in one read: the calls of all of them, by turn as given and then `callId`. */
  ofTurns(turnIds: readonly string[]): Promise<readonly SessionToolCall[]>;

  byParkedToken(token: string): Promise<SessionToolCall | null>;

  add(call: SessionToolCall): Promise<void>;

  /** Keep the changes made to a call this repository returned. */
  save(call: SessionToolCall): Promise<void>;

  /** Open calls whose deadline has passed, oldest deadline first: what the sweeper turns into an expiry. */
  overdue(now: Date, options: { readonly limit: number }): Promise<readonly SessionToolCall[]>;
}

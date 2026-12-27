import type { SessionMessage } from "../records";

export interface ISessionMessageRepository {
  append(message: SessionMessage): Promise<void>;

  get(turnId: string, messageId: string): Promise<SessionMessage | null>;

  count(turnId: string): Promise<number>;

  turnsOf(messageIds: readonly string[]): Promise<readonly string[]>;

  firstUserOfTurns(turnIds: readonly string[]): Promise<readonly SessionMessage[]>;

  ofTurns(turnIds: readonly string[]): Promise<readonly SessionMessage[]>;

  /** For each turn the newest `limit` messages below `before` (all when null); ascending within a turn. */
  newestOfTurns(turns: readonly { readonly turnId: string; readonly before: number | null }[], limit: number): Promise<readonly SessionMessage[]>;

  bySequences(turns: readonly { readonly turnId: string; readonly sequences: readonly number[] }[]): Promise<readonly SessionMessage[]>;

  byIds(turns: readonly { readonly turnId: string; readonly ids: readonly string[] }[]): Promise<readonly SessionMessage[]>;

  /** The messages of these turns whose stored text contains one of these strings. */
  mentioning(turnIds: readonly string[], needles: readonly string[]): Promise<readonly SessionMessage[]>;
}

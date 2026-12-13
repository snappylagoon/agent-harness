import type { SessionMessage } from "../records";

/** `ISessionMessageRepository`: a turn's messages, the loop's own `AiMessage`s, only ever appended. */
export interface ISessionMessageRepository {
  append(message: SessionMessage): Promise<void>;

  get(turnId: string, messageId: string): Promise<SessionMessage | null>;

  /** How many messages the turn holds: the `sequence` of the next one. */
  count(turnId: string): Promise<number>;

  /** The distinct turns that hold these messages, in no order: where a summary's `covers` came from. */
  turnsOf(messageIds: readonly string[]): Promise<readonly string[]>;

  /**
   * The messages of these turns, turn by the order given and message by `sequence`: a timeline's transcript when the
   * turns are its own, in order.
   */
  ofTurns(turnIds: readonly string[]): Promise<readonly SessionMessage[]>;
}

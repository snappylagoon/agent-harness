import type { SessionMessage } from "../records";

export interface ISessionMessageRepository {
  append(message: SessionMessage): Promise<void>;

  get(turnId: string, messageId: string): Promise<SessionMessage | null>;

  count(turnId: string): Promise<number>;

  turnsOf(messageIds: readonly string[]): Promise<readonly string[]>;

  ofTurns(turnIds: readonly string[]): Promise<readonly SessionMessage[]>;
}

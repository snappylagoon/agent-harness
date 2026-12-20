import type {
  SessionMessageFeedback,
  SessionRating,
  SessionTurnFeedback,
} from "../records";

export interface ISessionFeedbackRepository {
  turnFeedback(turnId: string, reviewedBy: string): Promise<SessionTurnFeedback | null>;

  messageFeedback(turnId: string, messageId: string, reviewedBy: string): Promise<SessionMessageFeedback | null>;

  add(feedback: SessionTurnFeedback | SessionMessageFeedback): Promise<void>;

  save(feedback: SessionTurnFeedback | SessionMessageFeedback): Promise<void>;

  delete(feedback: SessionTurnFeedback | SessionMessageFeedback): Promise<void>;

  turnTally(turnId: string): Promise<ReadonlyMap<SessionRating, number>>;

  messageTally(turnId: string, messageId: string): Promise<ReadonlyMap<SessionRating, number>>;
}

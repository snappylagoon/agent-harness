import type {
  SessionMessageFeedback,
  SessionRating,
  SessionTurnFeedback,
} from "../records";

/** `ISessionFeedbackRepository`: a person's rating of a turn or of one message of it. */
export interface ISessionFeedbackRepository {
  turnFeedback(turnId: string, reviewedBy: string): Promise<SessionTurnFeedback | null>;

  messageFeedback(turnId: string, messageId: string, reviewedBy: string): Promise<SessionMessageFeedback | null>;

  add(feedback: SessionTurnFeedback | SessionMessageFeedback): Promise<void>;

  /** Keep the changes made to a rating this repository returned (`sessionFeedbackRate` made them). */
  save(feedback: SessionTurnFeedback | SessionMessageFeedback): Promise<void>;

  /** Take a rating back: the row goes, and so does its place in the tally. Only the rater's own is ever passed. */
  delete(feedback: SessionTurnFeedback | SessionMessageFeedback): Promise<void>;

  /** The count of each rating given (a rating nobody gave may be left out). */
  turnTally(turnId: string): Promise<ReadonlyMap<SessionRating, number>>;

  messageTally(turnId: string, messageId: string): Promise<ReadonlyMap<SessionRating, number>>;
}

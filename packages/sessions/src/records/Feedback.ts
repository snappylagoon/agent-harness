import { z } from "zod";

/**
 * What a person thought of a turn, or of one message of it: a rating, kept by the session.
 *
 * One scale: 1 bad, 2 neutral, 3 good (`SessionRating`), one rating per person and target, and re-rating with a
 * different value updates it in place while re-rating with the same one touches nothing (`sessionFeedbackRate`). A
 * rating is a reading, never a work item: no lifecycle, and nothing to resolve.
 *
 * A turn is rated only once it is terminal and only where the session type collects feedback
 * (`SessionConfig.feedback.collect`); both are the operation's rule. `reviewedBy` comes from the authenticated caller,
 * never from the body.
 *
 * Every rating says how far its rater can be trusted (`SessionFeedbackAttribution`): the client that asserts the
 * caller also says whether it authenticated that identity (`verified`) or was handed it (`claimed`), and through which
 * of its surfaces. The row keeps its latest writer's.
 */
export const SessionRating = { Bad: 1, Neutral: 2, Good: 3 } as const;
export type SessionRating = (typeof SessionRating)[keyof typeof SessionRating];

/** How much the client can vouch for the rater it asserts. */
export const SessionFeedbackTrust = {
  /** Derived from an identity the client authenticated: not supplied by whoever asked. */
  Verified: "verified",
  /** Supplied by whoever asked (a tool argument, a callback): the client could not check it. */
  Claimed: "claimed",
} as const;
export type SessionFeedbackTrust = (typeof SessionFeedbackTrust)[keyof typeof SessionFeedbackTrust];
export const SessionFeedbackTrustSchema = z.enum(SessionFeedbackTrust);

/**
 * How far a rating's rater can be trusted, and where it came from. `trust` has no default on purpose: a default would
 * let a new call site be `verified` by omission, the mistake this exists to make impossible.
 */
export const SessionFeedbackAttributionSchema = z
  .strictObject({
    trust: SessionFeedbackTrustSchema,
    /** The client's surface: "portal", "dev-mcp", "slack", ... */
    surface: z.string().min(1).max(64),
  })
  .readonly();
export type SessionFeedbackAttribution = z.infer<typeof SessionFeedbackAttributionSchema>;

/** The rating itself, once. Not mapped; the two targets below are. */
export type SessionFeedback = {
  reviewedBy: string;
  rating: SessionRating;
  trust: SessionFeedbackTrust;
  surface: string;
  comment: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
};

export type SessionTurnFeedback = SessionFeedback & { turnId: string };

/** `turnId` with `messageId`: the message, which is addressed within its turn. */
export type SessionMessageFeedback = SessionFeedback & { turnId: string; messageId: string };

/**
 * Take a new rating from `attribution`, and say whether anything changed. The same rating, comment and attribution is a
 * no-op: no write, no timestamp. A comment is replaced as given, so `null` clears it.
 */
export function sessionFeedbackRate(
  feedback: SessionFeedback,
  rating: SessionRating,
  comment: string | null,
  attribution: SessionFeedbackAttribution,
  at: Date,
): boolean {
  if (
    rating === feedback.rating &&
    comment === feedback.comment &&
    attribution.trust === feedback.trust &&
    attribution.surface === feedback.surface
  ) {
    return false;
  }
  feedback.rating = rating;
  feedback.comment = comment;
  feedback.trust = attribution.trust;
  feedback.surface = attribution.surface;
  feedback.updatedAt = at;
  return true;
}

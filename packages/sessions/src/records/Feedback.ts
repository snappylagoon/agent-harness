import { z } from "zod";

export const SessionRating = { Bad: 1, Neutral: 2, Good: 3 } as const;
export type SessionRating = (typeof SessionRating)[keyof typeof SessionRating];

export const SessionFeedbackTrust = {
  Verified: "verified",
  Claimed: "claimed",
} as const;
export type SessionFeedbackTrust = (typeof SessionFeedbackTrust)[keyof typeof SessionFeedbackTrust];
export const SessionFeedbackTrustSchema = z.enum(SessionFeedbackTrust);

export const SessionFeedbackAttributionSchema = z
  .strictObject({
    trust: SessionFeedbackTrustSchema,
    surface: z.string().min(1).max(64),
  })
  .readonly();
export type SessionFeedbackAttribution = z.infer<typeof SessionFeedbackAttributionSchema>;

export type SessionFeedback = {
  reviewedBy: string;
  rating: SessionRating;
  trust: SessionFeedbackTrust;
  surface: string;
  comment: string | null;
  preferredResponse?: string | null;
  score?: number | null;
  flagged?: boolean;
  createdAt: Date | null;
  updatedAt: Date | null;
};

export type SessionTurnFeedback = SessionFeedback & { turnId: string };

export type SessionMessageFeedback = SessionFeedback & { turnId: string; messageId: string };

export type SessionFeedbackReview = {
  readonly preferredResponse?: string | null;
  readonly score?: number | null;
  readonly flagged?: boolean;
};

export function sessionFeedbackRate(
  feedback: SessionFeedback,
  rating: SessionRating,
  comment: string | null,
  attribution: SessionFeedbackAttribution,
  at: Date,
  review: SessionFeedbackReview = {},
): boolean {
  const preferredResponse = review.preferredResponse === undefined ? (feedback.preferredResponse ?? null) : review.preferredResponse;
  const score = review.score === undefined ? (feedback.score ?? null) : review.score;
  const flagged = review.flagged === undefined ? (feedback.flagged ?? false) : review.flagged;
  if (
    rating === feedback.rating &&
    comment === feedback.comment &&
    preferredResponse === (feedback.preferredResponse ?? null) &&
    score === (feedback.score ?? null) &&
    flagged === (feedback.flagged ?? false) &&
    attribution.trust === feedback.trust &&
    attribution.surface === feedback.surface
  ) {
    return false;
  }
  feedback.rating = rating;
  feedback.comment = comment;
  feedback.preferredResponse = preferredResponse;
  feedback.score = score;
  feedback.flagged = flagged;
  feedback.trust = attribution.trust;
  feedback.surface = attribution.surface;
  feedback.updatedAt = at;
  return true;
}

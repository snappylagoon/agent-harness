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
  createdAt: Date | null;
  updatedAt: Date | null;
};

export type SessionTurnFeedback = SessionFeedback & { turnId: string };

export type SessionMessageFeedback = SessionFeedback & { turnId: string; messageId: string };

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

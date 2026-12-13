/**
 * The host's feedback methods (G8): a person's 1, 2, 3 rating of a turn, or of one answer of it when `messageId` is given.
 *
 * `attribution.trust` is the server's, never a caller's: it is a second argument with no default, so a call site cannot be
 * `verified` by omission (see `SessionFeedbackAttributionSchema`). What the caller gives is the `surface` (which client).
 */

import type { AiCaller } from "@agent-harness/core";
import { SessionFeedbackAttributionSchema, SessionRating } from "@agent-harness/sessions";
import type { SessionFeedbackAttribution, SessionFeedbackTrust } from "@agent-harness/sessions";
import {
  SessionRefused,
  editMessageFeedback,
  editTurnFeedback,
  getFeedback,
  rateMessage,
  rateTurn,
  removeMessageFeedback,
  removeTurnFeedback,
} from "@agent-harness/sessions/services";
import type {
  EditMessageFeedbackOutput,
  EditTurnFeedbackOutput,
  GetFeedbackInput,
  GetFeedbackOutput,
  RateMessageOutput,
  RateTurnOutput,
  RemoveMessageFeedbackOutput,
  RemoveTurnFeedbackOutput,
} from "@agent-harness/sessions/services";
import type { MethodsContext } from "./Context";

/** What the caller says of itself: the client's surface (`web`, `cli`), 1 to 64 characters. The trust is not here. */
export type HostFeedbackAttribution = Omit<SessionFeedbackAttribution, "trust">;

type Target = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly turnId: string;
  /** Given: that answer's feedback; left out: the turn's. */
  readonly messageId?: string | null;
};

export type HostGetFeedbackInput = GetFeedbackInput;
export type HostRateFeedbackInput = Target & {
  readonly attribution: HostFeedbackAttribution;
  readonly rating: SessionRating;
  readonly comment?: string | null;
};
export type HostEditFeedbackInput = Target & {
  readonly attribution: HostFeedbackAttribution;
  readonly rating?: SessionRating | null;
  /** `null` clears the comment; left out keeps it. */
  readonly comment?: string | null;
};
export type HostRemoveFeedbackInput = Target & { readonly attribution: HostFeedbackAttribution };

/** Rate and edit give back the feedback row, whether it changed, and the tally; remove, whether one was removed and the tally. */
export type HostFeedbackWritten = RateTurnOutput | RateMessageOutput | EditTurnFeedbackOutput | EditMessageFeedbackOutput;
export type HostFeedbackRemoved = RemoveTurnFeedbackOutput | RemoveMessageFeedbackOutput;
export type { GetFeedbackOutput };

function attributionOf(given: HostFeedbackAttribution, trust: SessionFeedbackTrust): SessionFeedbackAttribution {
  const parsed = SessionFeedbackAttributionSchema.safeParse({ trust, surface: given.surface });
  if (!parsed.success) {
    throw new SessionRefused("invalid_input", "surface is 1 to 64 characters", { issues: parsed.error.issues.map((issue) => issue.message) });
  }
  return parsed.data;
}

function ratingOf(rating: number): SessionRating {
  if (rating !== SessionRating.Bad && rating !== SessionRating.Neutral && rating !== SessionRating.Good) {
    throw new SessionRefused("invalid_input", "rating is 1, 2 or 3");
  }
  return rating;
}

export async function getFeedbackOf(ctx: MethodsContext, input: HostGetFeedbackInput): Promise<GetFeedbackOutput> {
  return await ctx.withEnv((env) => getFeedback(env, input));
}

export async function rateFeedbackOf(ctx: MethodsContext, input: HostRateFeedbackInput, trust: SessionFeedbackTrust): Promise<HostFeedbackWritten> {
  const { messageId, attribution: given, ...rest } = input;
  const attribution = attributionOf(given, trust);
  const rating = ratingOf(input.rating);
  return await ctx.withEnv((env) =>
    messageId === undefined || messageId === null
      ? rateTurn(env, { ...rest, rating, attribution })
      : rateMessage(env, { ...rest, rating, attribution, messageId }),
  );
}

export async function editFeedbackOf(ctx: MethodsContext, input: HostEditFeedbackInput, trust: SessionFeedbackTrust): Promise<HostFeedbackWritten> {
  const { messageId, attribution: given, ...rest } = input;
  const attribution = attributionOf(given, trust);
  const rating = input.rating === undefined || input.rating === null ? input.rating : ratingOf(input.rating);
  return await ctx.withEnv((env) =>
    messageId === undefined || messageId === null
      ? editTurnFeedback(env, { ...rest, rating, attribution })
      : editMessageFeedback(env, { ...rest, rating, attribution, messageId }),
  );
}

export async function removeFeedbackOf(ctx: MethodsContext, input: HostRemoveFeedbackInput, trust: SessionFeedbackTrust): Promise<HostFeedbackRemoved> {
  const { messageId, attribution: given, ...rest } = input;
  const attribution = attributionOf(given, trust);
  return await ctx.withEnv((env) =>
    messageId === undefined || messageId === null
      ? removeTurnFeedback(env, { ...rest, attribution })
      : removeMessageFeedback(env, { ...rest, attribution, messageId }),
  );
}

/** `MikroSessionFeedbackRepository`: `ISessionFeedbackRepository` over MikroORM (all eight methods). */

import type { SessionMessageFeedback, SessionRating, SessionTurnFeedback } from "@agent-harness/sessions";
import type { ISessionFeedbackRepository } from "@agent-harness/sessions/repositories/Feedback";
import { SessionMessageFeedbackEntity, SessionTurnFeedbackEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { without } from "./Support";

function isMessageFeedback(feedback: SessionTurnFeedback | SessionMessageFeedback): feedback is SessionMessageFeedback {
  return "messageId" in feedback;
}

/** The key of the row a feedback record is. */
function keyOf(feedback: SessionTurnFeedback | SessionMessageFeedback): Record<string, string> {
  return isMessageFeedback(feedback)
    ? { turnId: feedback.turnId, messageId: feedback.messageId, reviewedBy: feedback.reviewedBy }
    : { turnId: feedback.turnId, reviewedBy: feedback.reviewedBy };
}

/** How many ratings of each value. */
function tally(rows: readonly { readonly rating: SessionRating }[]): ReadonlyMap<SessionRating, number> {
  const counts = new Map<SessionRating, number>();
  for (const row of rows) {
    counts.set(row.rating, (counts.get(row.rating) ?? 0) + 1);
  }
  return counts;
}

export class MikroSessionFeedbackRepository implements ISessionFeedbackRepository {
  constructor(private readonly unit: MikroUnit) {}

  async turnFeedback(turnId: string, reviewedBy: string): Promise<SessionTurnFeedback | null> {
    return await this.unit.one<SessionTurnFeedback>(SessionTurnFeedbackEntity, { turnId, reviewedBy });
  }

  async messageFeedback(turnId: string, messageId: string, reviewedBy: string): Promise<SessionMessageFeedback | null> {
    return await this.unit.one<SessionMessageFeedback>(SessionMessageFeedbackEntity, { turnId, messageId, reviewedBy });
  }

  async add(feedback: SessionTurnFeedback | SessionMessageFeedback): Promise<void> {
    const now = this.unit.now();
    feedback.createdAt ??= now;
    feedback.updatedAt ??= now;
    await this.unit.insert(isMessageFeedback(feedback) ? SessionMessageFeedbackEntity : SessionTurnFeedbackEntity, feedback);
  }

  async save(feedback: SessionTurnFeedback | SessionMessageFeedback): Promise<void> {
    const key = keyOf(feedback);
    await this.unit.update(
      isMessageFeedback(feedback) ? SessionMessageFeedbackEntity : SessionTurnFeedbackEntity,
      key,
      without(feedback, ...Object.keys(key)),
    );
  }

  async delete(feedback: SessionTurnFeedback | SessionMessageFeedback): Promise<void> {
    await this.unit.delete(isMessageFeedback(feedback) ? SessionMessageFeedbackEntity : SessionTurnFeedbackEntity, keyOf(feedback));
  }

  async turnTally(turnId: string): Promise<ReadonlyMap<SessionRating, number>> {
    return tally(await this.unit.rows<SessionTurnFeedback>(SessionTurnFeedbackEntity, { turnId }));
  }

  async messageTally(turnId: string, messageId: string): Promise<ReadonlyMap<SessionRating, number>> {
    return tally(await this.unit.rows<SessionMessageFeedback>(SessionMessageFeedbackEntity, { turnId, messageId }));
  }
}

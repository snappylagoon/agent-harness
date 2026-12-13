/**
 * A session turn's person, when the session layer runs the turn: answers given from anywhere reach the call it holds.
 *
 * The loop holds a call for a person (`approval`'s hold, `approvals.approvalTimeout`); while it holds, the turn is
 * `awaiting_approval` and its worker keeps beating. `answerTurn` stores a person's answer as a session request (kind
 * `answer`), in any process; the worker holding the turn finds it on its heartbeat (`SessionJournal.heartbeat`, as it finds
 * steers and cancels) and hands it here, where the hold is waiting. An answer to an ask nobody holds yet stays queued for
 * the next beat; one nobody ever takes expires with the queue's sweep.
 *
 * The request's `options` keep the Python keys (`ask_id`, `answer`, `turn_id`): they are stored data, read by whichever
 * process runs the turn.
 */

import { type AiAnswer, AiAnswerSchema } from "@agent-harness/core/ask/Answers";
import type { AiApprovalAsk, AiQuestionAsk } from "@agent-harness/core/ask/Asks";
import type { SessionRequest } from "./records/Request";

type Waiting = {
  settled: boolean;
  resolve: (answer: AiAnswer) => void;
};

/** An `AiResponder` whose answers come through the session store, one per held turn. */
export class SessionApprover {
  private readonly waiting = new Map<string, Waiting>();

  /** The responder form (`AiResponder`): wait for the answer to this ask. */
  async respond(ask: AiApprovalAsk | AiQuestionAsk): Promise<AiAnswer> {
    return await this.answerFor(ask.id);
  }

  /** The answer to `askId`, when it arrives: what a hold here waits on, and what a remote turn's relay waits on. */
  async answerFor(askId: string): Promise<AiAnswer> {
    const entry: Waiting = { settled: false, resolve: () => undefined };
    const answered = new Promise<AiAnswer>((resolve) => {
      entry.resolve = (answer: AiAnswer): void => {
        entry.settled = true;
        resolve(answer);
      };
    });
    this.waiting.set(askId, entry);
    try {
      return await answered;
    } finally {
      if (this.waiting.get(askId) === entry) {
        this.waiting.delete(askId);
      }
    }
  }

  /** Hand an answer to the hold waiting on its ask; false when nothing here waits on it (yet). */
  deliver(request: SessionRequest): boolean {
    const waiting = this.waiting.get(String(request.options["ask_id"]));
    if (waiting === undefined || waiting.settled) {
      return false;
    }
    waiting.resolve(AiAnswerSchema.parse(storedAnswer(request.options["answer"])));
    return true;
  }
}

/** An answer as the request kept it: JSON, so its `at` is an ISO string until it is read back as a date. */
function storedAnswer(stored: unknown): unknown {
  if (typeof stored === "object" && stored !== null && typeof (stored as { at?: unknown }).at === "string") {
    const answer = stored as { at: string };
    return { ...answer, at: new Date(answer.at) };
  }
  return stored;
}


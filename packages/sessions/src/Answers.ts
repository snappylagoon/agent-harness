
import { type AiAnswer, AiAnswerSchema } from "@agent-harness/core/ask/Answers";
import type { AiApprovalAsk, AiQuestionAsk } from "@agent-harness/core/ask/Asks";
import type { SessionRequest } from "./records/Request";

type Waiting = {
  settled: boolean;
  resolve: (answer: AiAnswer) => void;
};

export class SessionApprover {
  private readonly waiting = new Map<string, Waiting>();

  async respond(ask: AiApprovalAsk | AiQuestionAsk): Promise<AiAnswer> {
    return await this.answerFor(ask.id);
  }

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

  deliver(request: SessionRequest): boolean {
    const waiting = this.waiting.get(String(request.options["ask_id"]));
    if (waiting === undefined || waiting.settled) {
      return false;
    }
    waiting.resolve(AiAnswerSchema.parse(storedAnswer(request.options["answer"])));
    return true;
  }
}

function storedAnswer(stored: unknown): unknown {
  if (typeof stored === "object" && stored !== null && typeof (stored as { at?: unknown }).at === "string") {
    const answer = stored as { at: string };
    return { ...answer, at: new Date(answer.at) };
  }
  return stored;
}


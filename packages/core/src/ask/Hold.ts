import { checkAnswer, type AiAnswer } from "./Answers";
import type { AiApprovalAsk, AiAskLimits, AiQuestionAsk } from "./Asks";

export type AiResponder = (ask: AiApprovalAsk | AiQuestionAsk) => Promise<AiAnswer>;

export class AiHoldAnswered {
  constructor(readonly answer: AiAnswer) {}
}

export class AiHoldExpired {
  constructor(readonly seconds: number) {}
}

export class AiAskUnanswered extends Error {
  constructor(readonly seconds: number) {
    super(`nobody answered in ${seconds} s`);
    this.name = "AiAskUnanswered";
  }
}

export class AiHoldStopped {}

export class AiHoldBroke {
  constructor(readonly error: unknown) {}
}

export type AiHeld = AiHoldAnswered | AiHoldExpired | AiHoldStopped | AiHoldBroke;

type Settled<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown };

export async function hold(
  respond: AiResponder,
  ask: AiApprovalAsk | AiQuestionAsk,
  options: { timeout: number | null; stop?: Promise<unknown> | null; limits?: AiAskLimits },
): Promise<AiHeld> {
  let answered: Settled<AiAnswer> | null = null;
  let stopped = false;
  const asked = (async (): Promise<void> => {
    try {
      answered = { ok: true, value: await respond(ask) };
    } catch (error) {
      answered = { ok: false, error };
    }
  })();
  const stopper =
    options.stop === null || options.stop === undefined
      ? null
      : (async (): Promise<void> => {
          try {
            await options.stop;
          } catch {
          }
          stopped = true;
        })();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const racers: Promise<unknown>[] = [asked];
  if (stopper !== null) {
    racers.push(stopper);
  }
  if (options.timeout !== null) {
    racers.push(new Promise<void>((resolve) => (timer = setTimeout(resolve, options.timeout! * 1000))));
  }
  try {
    await Promise.race(racers);
    if (stopped && answered === null) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  } finally {
    clearTimeout(timer);
  }

  const result = answered as Settled<AiAnswer> | null;
  if (result !== null) {
    if (!result.ok) {
      if (result.error instanceof AiAskUnanswered) {
        return new AiHoldExpired(result.error.seconds);
      }
      return new AiHoldBroke(result.error);
    }
    try {
      return new AiHoldAnswered(checkAnswer(ask, result.value, options.limits));
    } catch (error) {
      return new AiHoldBroke(error);
    }
  }
  return stopped ? new AiHoldStopped() : new AiHoldExpired(options.timeout ?? 0);
}

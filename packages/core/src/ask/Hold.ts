import { checkAnswer, type AiAnswer } from "./Answers";
import type { AiApprovalAsk, AiAskLimits, AiQuestionAsk } from "./Asks";

/**
 * The hold: wait for a person while they are there.
 *
 * `AiResponder` is the one port that reaches a person: an ask in, their answer out. `hold` races it against a time limit
 * and a stop (a cancel, say), and says how the wait ended. An answer that does not fit its ask is the hold failing,
 * never a quiet acceptance, and a person who did not answer is never turned into an answer:
 *
 * | It ended because                                   | `hold` returns                 |
 * |----------------------------------------------------|--------------------------------|
 * | the person answered, and the answer fits the ask   | `AiHoldAnswered(answer)`       |
 * | nobody answered within `timeout`                   | `AiHoldExpired(seconds)`       |
 * | `stop` finished first                              | `AiHoldStopped()`              |
 * | the responder threw, or its answer does not fit    | `AiHoldBroke(error)`           |
 *
 * An answer that arrives together with a stop is an answer: the person was first. A JavaScript promise cannot be
 * canceled, so a responder that loses the race is left to finish and its result is ignored.
 */
export type AiResponder = (ask: AiApprovalAsk | AiQuestionAsk) => Promise<AiAnswer>;

export class AiHoldAnswered {
  constructor(readonly answer: AiAnswer) {}
}

export class AiHoldExpired {
  constructor(readonly seconds: number) {}
}

/** `stop` came first: whoever stopped it decides what happens to the ask. */
export class AiHoldStopped {}

export class AiHoldBroke {
  constructor(readonly error: unknown) {}
}

export type AiHeld = AiHoldAnswered | AiHoldExpired | AiHoldStopped | AiHoldBroke;

type Settled<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown };

/** Ask a person and wait: for their answer, for `timeout` seconds (`null` waits as long as it takes), or until `stop`. */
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
            // a stop that failed still finished: it is the caller's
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
      // the person may have answered in the same turn of the loop: they were first
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  } finally {
    clearTimeout(timer);
  }

  const result = answered as Settled<AiAnswer> | null;
  if (result !== null) {
    if (!result.ok) {
      return new AiHoldBroke(result.error);
    }
    try {
      return new AiHoldAnswered(checkAnswer(ask, result.value, options.limits));
    } catch (error) {
      // a broken responder, or an answer that does not fit, is never a quiet approval
      return new AiHoldBroke(error);
    }
  }
  return stopped ? new AiHoldStopped() : new AiHoldExpired(options.timeout ?? 0);
}

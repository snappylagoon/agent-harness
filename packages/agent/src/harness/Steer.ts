/**
 * The contract every harness shares for a steer (docs/HARNESSES.md, "Steering"). A steer is claimed, sent and settled once:
 * accepted (the harness proved it took it), unused (proven not consumed: it stays queued) or uncertain (held for the person).
 */
import type { AiSteer } from "../engine/Steering";
import type { AiAgentContext } from "../records/Context";
import { nativeSteer } from "./cli/Prompt";
import { AiSteerDeliveryUncertainty, type IAiHarnessServices, type IAiSteerDeliveryAttempt } from "./Services";

export const SteerSentKind = { Accepted: "accepted", Unused: "unused", Uncertain: "uncertain" } as const;
export type SteerSentKind = (typeof SteerSentKind)[keyof typeof SteerSentKind];

export type SteerSent =
  | { readonly kind: typeof SteerSentKind.Accepted; readonly receipt?: string }
  | { readonly kind: typeof SteerSentKind.Unused }
  | { readonly kind: typeof SteerSentKind.Uncertain; readonly cause: AiSteerDeliveryUncertainty };

export type SteerInput = Awaited<ReturnType<typeof nativeSteer>>;

/** What a harness that injects into a running turn has to say: can it take input now, and did it take this one. */
export interface ISteerPort {
  ready(): boolean;
  readonly maxCharacters?: number;
  /** How long to wait for the proof; `null` waits for as long as the run lives. */
  settleMs?(): number | null;
  send(input: SteerInput): Promise<SteerSent>;
}

export type SteerClaim = {
  readonly applied: boolean;
  /** The first settlement wins. True when the steer is now part of the turn. */
  settle(sent: SteerSent): Promise<boolean>;
};

const uncertain = (cause: AiSteerDeliveryUncertainty): SteerSent => ({ kind: SteerSentKind.Uncertain, cause });

/** Reserve the queued steer and mark its write as begun. `null` leaves it queued: nothing may be sent. */
export async function claimSteer(step: IAiHarnessServices, steer: AiSteer, allowed: () => boolean): Promise<SteerClaim | null> {
  if (!allowed()) return null;
  const journal = step.steerDelivery ?? null;
  let attempt: IAiSteerDeliveryAttempt | null = null;
  if (journal !== null) {
    attempt = await journal.reserve(steer);
    if (attempt === null) return null;
  }
  if (!allowed() || (attempt !== null && !(await attempt.beginWrite())) || !allowed()) {
    await attempt?.release();
    return null;
  }
  let applied = false;
  let settled: Promise<boolean> | null = null;
  const apply = async (sent: SteerSent): Promise<boolean> => {
    if (sent.kind === SteerSentKind.Unused) {
      await attempt?.release();
      return false;
    }
    if (sent.kind === SteerSentKind.Uncertain) {
      await attempt?.uncertain(sent.cause);
      return false;
    }
    if (attempt !== null && !(await attempt.accept(sent.receipt))) {
      await attempt.uncertain(AiSteerDeliveryUncertainty.TerminalExit);
      return false;
    }
    step.steering?.acknowledge(steer);
    applied = true;
    return true;
  };
  return {
    get applied() {
      return applied;
    },
    settle: (sent) => (settled ??= apply(sent)),
  };
}

/**
 * Delivers interrupting steers one at a time, in order. One that is not applied keeps everything behind it queued.
 * `stop` ends admission and holds the one in flight; `freeze` only ends admission; `close` waits for the one in flight.
 */
export function coordinateSteers(context: AiAgentContext, step: IAiHarnessServices, port: ISteerPort) {
  let frozen = false;
  let blocked = false;
  let chain: Promise<void> = Promise.resolve();
  let unsubscribe: (() => void) | null = null;
  let interrupt: ((cause: AiSteerDeliveryUncertainty) => void) | null = null;
  const allowed = (): boolean => !frozen && step.cancellation.requested === null && port.ready();

  const stop = (cause: AiSteerDeliveryUncertainty): void => {
    frozen = true;
    interrupt?.(cause);
  };
  void step.cancellation.wait().then(() => stop(AiSteerDeliveryUncertainty.AmbiguousWrite));

  const deliver = async (steer: AiSteer): Promise<boolean> => {
    if (!steer.interrupt || !allowed()) return false;
    const input = await nativeSteer(context, steer.message, step, true);
    if ((!input.text && !input.images.length) || input.text.length > (port.maxCharacters ?? Number.POSITIVE_INFINITY)) return false;
    const claim = await claimSteer(step, steer, allowed);
    if (claim === null) return false;
    if (!allowed()) return await claim.settle({ kind: SteerSentKind.Unused });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const sent = await new Promise<SteerSent>((resolve) => {
        interrupt = (cause) => resolve(uncertain(cause));
        const bound = port.settleMs?.() ?? null;
        if (bound !== null) timer = setTimeout(() => resolve(uncertain(AiSteerDeliveryUncertainty.Deadline)), bound);
        port.send(input).then(resolve, () => resolve(uncertain(AiSteerDeliveryUncertainty.TerminalExit)));
      });
      return await claim.settle(sent);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      interrupt = null;
    }
  };

  return {
    start(): void {
      unsubscribe ??= step.steering?.observe((steer) => {
        chain = chain.then(async () => {
          if (!blocked) blocked = !(await deliver(steer));
        }).catch(() => {
          blocked = true;
        });
      }) ?? null;
    },
    freeze(): void {
      frozen = true;
    },
    stop,
    async close(): Promise<void> {
      frozen = true;
      unsubscribe?.();
      await chain;
    },
  };
}

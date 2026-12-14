import type { SessionJournal } from "./SessionJournal";
import type { SessionEnv } from "./services/Support";
import { borrowTurnUnit } from "./TurnServiceUnit";

/** Trusted short service callbacks for exactly one generation. All repository work must be awaited inside the callback. */
export type TurnServices = {
  readonly sessionId: string;
  readonly turnId: string;
  run<T>(scope: { readonly sessionId: string; readonly turnId: string; readonly signal: AbortSignal }, work: (env: SessionEnv) => Promise<T>): Promise<T>;
};

const ServicePhase = { Preparing: "preparing", Active: "active", Closed: "closed" } as const;
type ServicePhase = (typeof ServicePhase)[keyof typeof ServicePhase];

/** The generation owns activation and closure; the journal owns serialization and transaction settlement. */
export function turnServices(env: SessionEnv, journal: SessionJournal, sessionId: string, turnId: string): {
  readonly services: TurnServices;
  activate(): void;
  close(): void;
} {
  let phase: ServicePhase = ServicePhase.Preparing;
  const closed = new AbortController();
  const services: TurnServices = {
    sessionId,
    turnId,
    async run(scope, work) {
      const signal = AbortSignal.any([scope.signal, closed.signal]);
      const check = (): void => {
        signal.throwIfAborted();
        if (phase !== ServicePhase.Active || scope.sessionId !== sessionId || scope.turnId !== turnId) {
          throw new Error("service callback does not own this active turn");
        }
      };
      check();
      return await journal.reading(async (uow) => {
        check();
        // A callback borrows repositories, never the owner's commit/rollback or a second transaction.
        const unit = borrowTurnUnit(uow, check);
        // Preserve live seam getters without inheriting the original environment's raw uow.
        const borrowed = Object.defineProperties(Object.create(null), {
          ...Object.getOwnPropertyDescriptors(env),
          uow: { value: unit.unit, enumerable: true },
          openUnit: { value: null, enumerable: true },
        }) as SessionEnv;
        try {
          const result = await work(borrowed);
          check();
          return result;
        } finally {
          unit.revoke();
        }
      }, signal);
    },
  };
  return {
    services,
    activate() { if (phase === ServicePhase.Preparing) phase = ServicePhase.Active; },
    close() { phase = ServicePhase.Closed; closed.abort(); },
  };
}

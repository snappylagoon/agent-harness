import { linkedSignal } from "@agent-harness/core/LinkedSignal";
import type { SessionJournal } from "./SessionJournal";
import type { SessionEnv } from "./services/Support";
import { borrowTurnUnit } from "./TurnServiceUnit";

export type TurnServices = {
  readonly sessionId: string;
  readonly turnId: string;
  run<T>(scope: { readonly sessionId: string; readonly turnId: string; readonly signal: AbortSignal }, work: (env: SessionEnv) => Promise<T>): Promise<T>;
};

const ServicePhase = { Preparing: "preparing", Active: "active", Closed: "closed" } as const;
type ServicePhase = (typeof ServicePhase)[keyof typeof ServicePhase];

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
      const link = linkedSignal(scope.signal, closed.signal);
      const signal = link.signal;
      const check = (): void => {
        signal.throwIfAborted();
        if (phase !== ServicePhase.Active || scope.sessionId !== sessionId || scope.turnId !== turnId) {
          throw new Error("service callback does not own this active turn");
        }
      };
      try {
        check();
        return await journal.reading(async (uow) => {
          check();
          const unit = borrowTurnUnit(uow, check);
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
      } finally {
        link.dispose();
      }
    },
  };
  return {
    services,
    activate() { if (phase === ServicePhase.Preparing) phase = ServicePhase.Active; },
    close() { phase = ServicePhase.Closed; closed.abort(); },
  };
}

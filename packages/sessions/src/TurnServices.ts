import type { SessionJournal } from "./SessionJournal";
import type { SessionEnv } from "./services/Support";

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
        const revoked: (() => void)[] = [];
        const repositories = new Map<PropertyKey, object>();
        const method = (member: (...args: unknown[]) => unknown, target: object): object => {
          const callable = Proxy.revocable(member, {
            apply(fn, _receiver, args) { check(); return Reflect.apply(fn, target, args); },
          });
          revoked.push(callable.revoke);
          return callable.proxy;
        };
        const borrow = (value: object): object => {
          const proxy = Proxy.revocable(value, {
            get(target, key) {
              check();
              const member = Reflect.get(target, key);
              return typeof member === "function" ? method(member, target) : member;
            },
          });
          revoked.push(proxy.revoke);
          return proxy.proxy;
        };
        const unit = Proxy.revocable(uow, {
          get(target, key) {
            check();
            if (key === "commit" || key === "rollback" || key === Symbol.asyncDispose || key === "withEventLog" || key === "afterCommit") {
              throw new Error("service callback cannot settle its generation transaction");
            }
            const member = Reflect.get(target, key);
            if (typeof member === "object" && member !== null) {
              if (!repositories.has(key)) repositories.set(key, borrow(member));
              return repositories.get(key);
            }
            return typeof member === "function" ? method(member, target) : member;
          },
        });
        const borrowed = Object.create(env) as SessionEnv;
        Object.defineProperties(borrowed, {
          uow: { value: unit.proxy },
          openUnit: { value: null },
        });
        try {
          const result = await work(borrowed);
          check();
          return result;
        } finally {
          unit.revoke();
          for (const revoke of revoked) revoke();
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

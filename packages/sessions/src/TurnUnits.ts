import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";

const held = new Map<string, ISessionUnitOfWork>();

const keyOf = (sessionId: string): string => sessionId.replaceAll("-", "");

export function holdTurnUnit(sessionId: string, uow: ISessionUnitOfWork): () => void {
  const key = keyOf(sessionId);
  held.set(key, uow);
  return () => {
    if (held.get(key) === uow) {
      held.delete(key);
    }
  };
}

export function turnUnitOf(conversationId: string | null | undefined): ISessionUnitOfWork | undefined {
  return conversationId === null || conversationId === undefined ? undefined : held.get(conversationId);
}

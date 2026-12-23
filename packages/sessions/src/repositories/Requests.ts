import type { RequestEventKind, SessionRequest } from "../records";

export interface ISessionRequestRepository {
  add(request: SessionRequest): Promise<void>;

  get(requestId: string): Promise<SessionRequest | null>;

  save(request: SessionRequest): Promise<void>;

  move(request: SessionRequest, event: RequestEventKind): Promise<boolean>;

  saveWhileQueued(request: SessionRequest): Promise<boolean>;

  resequence(moved: SessionRequest, seats: readonly { readonly id: string; readonly seq: number }[]): Promise<void>;

  locked(requestId: string): Promise<SessionRequest | null>;

  nextSeq(sessionId: string): Promise<number>;

  byKey(sessionId: string, key: string): Promise<SessionRequest | null>;

  queued(sessionId: string): Promise<readonly SessionRequest[]>;

  answers(sessionId: string): Promise<readonly SessionRequest[]>;

  steers(sessionId: string): Promise<readonly SessionRequest[]>;

  depth(sessionId: string): Promise<number>;

  ofSession(sessionId: string, options?: { readonly limit?: number }): Promise<readonly SessionRequest[]>;

  appliedTo(sessionId: string, turnId: string): Promise<readonly SessionRequest[]>;

  expired(now: Date, options: { readonly limit: number }): Promise<readonly SessionRequest[]>;
}

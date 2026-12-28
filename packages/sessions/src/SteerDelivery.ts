import {
  AiSteerDeliveryUncertainty,
  type AiSteer,
  type IAiSteerDelivery,
  type IAiSteerDeliveryAttempt,
} from "@agent-harness/agent";
import { newId } from "@agent-harness/core/Authoring";
import type { ISessionUnitOfWork } from "./repositories";
import {
  RequestAttemptEventKind,
  RequestAttemptState,
  RequestAttemptUncertainty,
  SessionRequestKind,
  SessionRequestState,
  SessionState,
  attemptUnresolved,
  requestAttempt,
  requestAttemptStep,
  requestTakenBy,
  sessionTurnStateHeld,
  withRequestAttempt,
} from "./records";
import type { RequestAttempt, RequestAttemptIdentity, SessionRequest } from "./records";

export type SteerDeliveryHost = {
  readonly sessionId: string;
  readonly turnId: string;
  readonly owner: string;
  /** Runs one short journal-locked transaction on the owning unit and commits before returning. */
  run<T>(work: (uow: ISessionUnitOfWork) => Promise<T>): Promise<T>;
};

function decode(request: Pick<SessionRequest, "options">): RequestAttempt | null {
  try {
    return requestAttempt(request);
  } catch {
    return null;
  }
}

function uncertaintyOf(cause: AiSteerDeliveryUncertainty): RequestAttemptUncertainty | null {
  switch (cause) {
    case AiSteerDeliveryUncertainty.Crash:
      return RequestAttemptUncertainty.Crash;
    case AiSteerDeliveryUncertainty.AmbiguousWrite:
      return RequestAttemptUncertainty.AmbiguousWrite;
    case AiSteerDeliveryUncertainty.Deadline:
      return RequestAttemptUncertainty.Deadline;
    case AiSteerDeliveryUncertainty.TerminalExit:
      return RequestAttemptUncertainty.TerminalExit;
    default:
      return null;
  }
}

async function writable(host: SteerDeliveryHost, uow: ISessionUnitOfWork): Promise<boolean> {
  const live = await uow.turns.liveness(host.turnId);
  if (live === null || !sessionTurnStateHeld(live.state) || live.cancelReason !== null) {
    return false;
  }
  const session = await uow.sessions.get(host.sessionId);
  if (session === null || session.state === SessionState.Closed) {
    return false;
  }
  return (await uow.turns.holderOf(host.turnId)) === host.owner;
}

async function isHead(host: SteerDeliveryHost, uow: ISessionUnitOfWork, requestId: string): Promise<boolean> {
  const steers = (await uow.requests.steers(host.sessionId)).filter((one) => requestTakenBy(one) === host.turnId);
  return steers[0]?.id === requestId;
}

async function hasOutstanding(host: SteerDeliveryHost, uow: ISessionUnitOfWork, exceptRequestId: string): Promise<boolean> {
  for (const other of await uow.requests.queued(host.sessionId)) {
    if (other.id === exceptRequestId) {
      continue;
    }
    const attempt = decode(other);
    if (attempt === null || attempt.state === RequestAttemptState.None) {
      continue;
    }
    if (attempt.turnId === host.turnId && attemptUnresolved(attempt)) {
      return true;
    }
  }
  return false;
}

export class JournalSteerDelivery implements IAiSteerDelivery {
  constructor(private readonly host: SteerDeliveryHost) {}

  async reserve(steer: AiSteer): Promise<IAiSteerDeliveryAttempt | null> {
    const requestId = steer.ref;
    if (requestId === null || requestId === "") {
      return null;
    }
    try {
      return await this.host.run(async (uow) => {
        const request = await uow.requests.locked(requestId);
        if (request === null || request.sessionId !== this.host.sessionId) {
          return null;
        }
        if (request.state !== SessionRequestState.Queued || request.kind !== SessionRequestKind.Steer) {
          return null;
        }
        if (requestTakenBy(request) !== this.host.turnId) {
          return null;
        }
        if (!(await writable(this.host, uow))) {
          return null;
        }
        const current = decode(request);
        if (current === null || current.state !== RequestAttemptState.None) {
          return null;
        }
        if (!(await isHead(this.host, uow, request.id))) {
          return null;
        }
        if (await hasOutstanding(this.host, uow, request.id)) {
          return null;
        }
        const identity: RequestAttemptIdentity = {
          sessionId: this.host.sessionId,
          requestId: request.id,
          turnId: this.host.turnId,
          attemptId: newId(),
          owner: this.host.owner,
        };
        const next = requestAttemptStep(current, { kind: RequestAttemptEventKind.Reserve, ...identity });
        if (next === null) {
          return null;
        }
        request.options = withRequestAttempt(request.options, next);
        await uow.requests.save(request);
        return new JournalSteerDeliveryAttempt(this.host, identity);
      });
    } catch {
      return null;
    }
  }
}

class JournalSteerDeliveryAttempt implements IAiSteerDeliveryAttempt {
  constructor(private readonly host: SteerDeliveryHost, private readonly identity: RequestAttemptIdentity) {}

  get requestId(): string {
    return this.identity.requestId;
  }

  get attemptId(): string {
    return this.identity.attemptId;
  }

  get turnId(): string {
    return this.identity.turnId;
  }

  get owner(): string {
    return this.identity.owner;
  }

  async beginWrite(receipt?: string | null): Promise<boolean> {
    return await this.change(async (uow, request, attempt) => {
      if (!(await writable(this.host, uow))) {
        return null;
      }
      if (request.kind !== SessionRequestKind.Steer || requestTakenBy(request) !== this.host.turnId) {
        return null;
      }
      if (!(await isHead(this.host, uow, request.id))) {
        return null;
      }
      if (await hasOutstanding(this.host, uow, request.id)) {
        return null;
      }
      return requestAttemptStep(attempt, {
        kind: RequestAttemptEventKind.Write,
        ...this.identity,
        ...(receipt === undefined ? {} : { receipt }),
      });
    });
  }

  async receipt(receipt: string): Promise<boolean> {
    if (typeof receipt !== "string" || receipt.length === 0) {
      return false;
    }
    return await this.change((_uow, _request, attempt) =>
      requestAttemptStep(attempt, { kind: RequestAttemptEventKind.Receipt, ...this.identity, receipt }),
    );
  }

  async accept(receipt?: string | null): Promise<boolean> {
    return await this.change(async (uow, _request, attempt) => {
      if (!(await writable(this.host, uow))) {
        return null;
      }
      return requestAttemptStep(attempt, {
        kind: RequestAttemptEventKind.Accept,
        ...this.identity,
        ...(receipt === undefined ? {} : { receipt }),
      });
    });
  }

  async release(): Promise<boolean> {
    return await this.change((_uow, _request, attempt) =>
      requestAttemptStep(attempt, { kind: RequestAttemptEventKind.Release, ...this.identity }),
    );
  }

  async uncertain(cause: AiSteerDeliveryUncertainty): Promise<boolean> {
    const mapped = uncertaintyOf(cause);
    if (mapped === null) {
      return false;
    }
    return await this.change((_uow, _request, attempt) =>
      requestAttemptStep(attempt, { kind: RequestAttemptEventKind.Uncertain, ...this.identity, cause: mapped }),
    );
  }

  private async change(
    build: (uow: ISessionUnitOfWork, request: SessionRequest, attempt: RequestAttempt) => Promise<RequestAttempt | null> | RequestAttempt | null,
  ): Promise<boolean> {
    try {
      return await this.host.run(async (uow) => {
        const request = await uow.requests.locked(this.identity.requestId);
        if (request === null || request.sessionId !== this.identity.sessionId || request.state !== SessionRequestState.Queued) {
          return false;
        }
        if ((await uow.turns.holderOf(this.identity.turnId)) !== this.identity.owner) {
          return false;
        }
        const attempt = decode(request);
        if (attempt === null) {
          return false;
        }
        const next = await build(uow, request, attempt);
        if (next === null) {
          return false;
        }
        request.options = withRequestAttempt(request.options, next);
        await uow.requests.save(request);
        return true;
      });
    } catch {
      return false;
    }
  }
}

import type { AiCaller } from "@agent-harness/core/Authoring";
import { newId } from "@agent-harness/core/Authoring";
import { aiMessageWithId } from "@agent-harness/core/Authoring";
import { jsonCopy } from "@agent-harness/core";
import { SessionAction } from "../Access";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import {
  DEFAULT_QUEUE_TTL_SECONDS,
  EDITED_AT,
  PROMOTED_AT,
  REQUEST_ATTEMPT,
  RequestAttemptEventKind,
  RequestAttemptResolution,
  RequestAttemptState,
  RequestEventKind,
  STEER_NO_INTERRUPT,
  SessionRequestDisposition,
  SessionRequestKind,
  SessionRequestState,
  SessionState,
  TAKEN_BY,
  TRUSTED_ORIGIN,
  newSessionRequest,
  requestOriginOf,
  requestAttempt,
  requestAttemptStep,
  type RequestAttempt,
  type RequestAttemptIdentity,
  type Session,
  type SessionRequest,
  withRequestAttempt,
} from "../records";
import { loadRunSettings } from "./TurnRunner";
import { type SessionEnv, loadSession, requireState, sessionAccess, wakeTurnAfterCommit } from "./Support";

const DELIVERY_RESOLUTION = "delivery_resolution";
const DELIVERY_OPTION_KEYS: ReadonlySet<string> = new Set([
  REQUEST_ATTEMPT,
  TAKEN_BY,
  PROMOTED_AT,
  STEER_NO_INTERRUPT,
  EDITED_AT,
  DELIVERY_RESOLUTION,
  TRUSTED_ORIGIN,
  "when_idle",
]);

type DeliveryResolutionRecord = {
  readonly attemptId: string;
  readonly resolution: RequestAttemptResolution;
  readonly replacementId: string | null;
};

export type ResolveSteerDeliveryInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly requestId: string;
  readonly attemptId: string;
  readonly resolution: RequestAttemptResolution;
  /** Required to be true when resolving by resending: the original may already have reached the model. */
  readonly acknowledgeDuplicateRisk?: boolean;
};

export type ResolveSteerDeliveryOutput = {
  readonly request: SessionRequest;
  readonly replacement: SessionRequest | null;
  readonly resolution: RequestAttemptResolution;
  readonly created: boolean;
};

function replacementKey(attempt: RequestAttemptIdentity): string {
  return `steer-delivery-resend:${attempt.requestId}:${attempt.attemptId}`;
}

function resolutionRecordOf(options: Readonly<Record<string, unknown>>): DeliveryResolutionRecord | null {
  const value = options[DELIVERY_RESOLUTION];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record["attemptId"] !== "string" ||
    record["attemptId"].length === 0 ||
    (record["resolution"] !== RequestAttemptResolution.Dismissed && record["resolution"] !== RequestAttemptResolution.Resent) ||
    (record["replacementId"] !== null && (typeof record["replacementId"] !== "string" || record["replacementId"].length === 0))
  ) {
    return null;
  }
  return {
    attemptId: record["attemptId"],
    resolution: record["resolution"],
    replacementId: record["replacementId"],
  };
}

function withResolutionRecord(options: Record<string, unknown>, record: DeliveryResolutionRecord): Record<string, unknown> {
  return { ...options, [DELIVERY_RESOLUTION]: { ...record } };
}

function parseAttempt(request: SessionRequest): RequestAttempt {
  try {
    return requestAttempt(request);
  } catch {
    throw new SessionConflict("invalid_request_attempt", `request ${request.id} has malformed delivery attempt metadata`);
  }
}

function checkedResolution(input: ResolveSteerDeliveryInput): RequestAttemptResolution {
  if (input.resolution !== RequestAttemptResolution.Dismissed && input.resolution !== RequestAttemptResolution.Resent) {
    throw new SessionRefused(
      "invalid_input",
      `resolution must be '${RequestAttemptResolution.Dismissed}' or '${RequestAttemptResolution.Resent}'`,
    );
  }
  if (typeof input.attemptId !== "string" || input.attemptId.length === 0) {
    throw new SessionRefused("invalid_input", "attemptId must name the uncertain delivery attempt");
  }
  if (input.resolution === RequestAttemptResolution.Resent && input.acknowledgeDuplicateRisk !== true) {
    throw new SessionRefused(
      "duplicate_risk_unacknowledged",
      "resending an uncertain steer may deliver the message twice: acknowledge the duplicate risk explicitly",
    );
  }
  return input.resolution;
}

function cleanOptions(options: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (!DELIVERY_OPTION_KEYS.has(key)) {
      kept[key] = value;
    }
  }
  return jsonCopy(kept);
}

async function replacementKeyFor(env: SessionEnv, sessionId: string, attempt: RequestAttemptIdentity): Promise<string> {
  const base = replacementKey(attempt);
  if ((await env.uow.requests.byKey(sessionId, base)) === null) {
    return base;
  }
  let key = `${base}:${newId()}`;
  while ((await env.uow.requests.byKey(sessionId, key)) !== null) {
    key = `${base}:${newId()}`;
  }
  return key;
}

async function freshReplacement(
  env: SessionEnv,
  session: Session,
  request: SessionRequest,
  attempt: RequestAttemptIdentity,
): Promise<SessionRequest> {
  const queue = (await loadRunSettings(env, session)).config.queue ?? {};
  const now = env.clock.now();
  const ttlSeconds = queue.ttlSeconds || DEFAULT_QUEUE_TTL_SECONDS;
  return newSessionRequest({
    sessionId: request.sessionId,
    seq: await env.uow.requests.nextSeq(request.sessionId),
    content: aiMessageWithId(request.content, newId()),
    authorId: request.authorId,
    authorKind: request.authorKind,
    kind: SessionRequestKind.Message,
    disposition: SessionRequestDisposition.NextTurn,
    state: SessionRequestState.Queued,
    options: cleanOptions(request.options),
    reason: null,
    idempotencyKey: await replacementKeyFor(env, session.id, attempt),
    timelineId: request.timelineId,
    expiresAt: new Date(now.getTime() + ttlSeconds * 1000),
  });
}

async function recordedReplacement(
  env: SessionEnv,
  sessionId: string,
  request: SessionRequest,
  attempt: RequestAttemptIdentity,
  resolution: RequestAttemptResolution,
): Promise<SessionRequest | null> {
  const record = resolutionRecordOf(request.options);
  if (record === null || record.attemptId !== attempt.attemptId || record.resolution !== resolution) {
    throw new SessionConflict("replacement_missing", `request ${request.id} has no recorded replacement for its resolution`);
  }
  if (resolution !== RequestAttemptResolution.Resent || record.replacementId === null) {
    return null;
  }
  const replacement = await env.uow.requests.get(record.replacementId);
  if (replacement === null || replacement.sessionId !== sessionId) {
    throw new SessionConflict("replacement_missing", `request ${request.id} names a missing replacement ${record.replacementId}`);
  }
  return replacement;
}

export async function resolveSteerDelivery(
  env: SessionEnv,
  input: ResolveSteerDeliveryInput,
): Promise<ResolveSteerDeliveryOutput> {
  const resolution = checkedResolution(input);
  const uow = env.uow;
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Run });
  const request = await uow.requests.locked(input.requestId);
  if (
    request === null ||
    request.sessionId !== session.id ||
    (request.authorId !== input.caller.id && !(await sessionAccess(env, input.caller, session, SessionAction.Admin)))
  ) {
    throw new SessionNotFound("request_not_found", `no request ${input.requestId} in this session`);
  }
  if (requestOriginOf(request.options) !== null) {
    throw new SessionRefused("not_user_request", `request ${request.id} is an automatic update and cannot be resolved by hand`);
  }
  if (request.kind !== SessionRequestKind.Steer) {
    throw new SessionConflict("request_not_a_steer", `request ${request.id} is a ${request.kind}, not a steer`);
  }
  const attempt = parseAttempt(request);
  if (attempt.state !== RequestAttemptState.None) {
    if (attempt.sessionId !== session.id || attempt.requestId !== request.id || attempt.attemptId !== input.attemptId) {
      throw new SessionConflict(
        "attempt_mismatch",
        `request ${request.id} has no delivery attempt ${input.attemptId} for this session and request`,
      );
    }
  }
  if (attempt.state === RequestAttemptState.Resolved) {
    if (attempt.resolution !== resolution) {
      throw new SessionConflict(
        "attempt_already_resolved",
        `request ${request.id} was already resolved as ${attempt.resolution}`,
      );
    }
    const replacement =
      resolution === RequestAttemptResolution.Resent
        ? await recordedReplacement(env, session.id, request, attempt, resolution)
        : null;
    return { request, replacement, resolution, created: false };
  }
  if (attempt.state !== RequestAttemptState.Uncertain) {
    throw new SessionConflict(
      "request_not_uncertain",
      `request ${request.id} has no uncertain delivery attempt to resolve (it is ${attempt.state})`,
    );
  }
  if (request.state !== SessionRequestState.Queued) {
    throw new SessionConflict("request_not_queued", `request ${request.id} is not waiting any more`);
  }
  if (resolution === RequestAttemptResolution.Resent) {
    requireState(session, [SessionState.Active, SessionState.Suspended], "resend a message");
  }
  const identity: RequestAttemptIdentity = {
    sessionId: attempt.sessionId,
    requestId: attempt.requestId,
    turnId: attempt.turnId,
    attemptId: attempt.attemptId,
    owner: attempt.owner,
  };
  const next = requestAttemptStep(attempt, { kind: RequestAttemptEventKind.Resolve, ...identity, resolution });
  if (next === null) {
    throw new SessionConflict("request_not_uncertain", `request ${request.id} cannot be resolved as ${resolution}`);
  }

  const replacement = resolution === RequestAttemptResolution.Resent ? await freshReplacement(env, session, request, attempt) : null;
  request.options = withResolutionRecord(withRequestAttempt(request.options, next), {
    attemptId: attempt.attemptId,
    resolution,
    replacementId: replacement?.id ?? null,
  });
  if (!(await uow.requests.move(request, RequestEventKind.Withdraw))) {
    throw new SessionConflict("request_not_queued", `request ${request.id} changed while it was being resolved`);
  }
  if (replacement !== null) {
    await uow.requests.add(replacement);
  }
  wakeTurnAfterCommit(env, attempt.turnId);
  return { request, replacement, resolution, created: replacement !== null };
}

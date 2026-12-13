/** What the memory services share: input checks, a fact a caller wrote, the change record, the kinds a session allows. */
import type { AiCaller } from "@agent-harness/core/Caller";
import { checkedTags, MAX_TAGS } from "@agent-harness/core/MemoryTags";
import { SessionAction } from "../Access";
import { SessionNotFound, SessionRefused } from "../Errors";
import { memoryBoundaryLockKey } from "../MemoryBoundary";
import type { MemoryBoundary } from "../MemoryBoundary";
import { boundaryOfSession, clear } from "../MemoryTombstones";
import { MemoryChangeAction, MemoryOrigin, newSessionMemory, newSessionMemoryChange } from "../records";
import type { Session, SessionMemory } from "../records";
import { loadSession } from "./Support";
import type { SessionEnv } from "./Support";

/** What pydantic refused on the Python inputs. */
export function invalid(message: string): SessionRefused {
  return new SessionRefused("invalid_input", message);
}

export function requireText(name: string, value: string | null | undefined): void {
  if (value !== null && value !== undefined && value.length < 1) {
    throw invalid(`${name} must not be empty`);
  }
}

export function tagsChecked(tags: readonly string[]): readonly string[] {
  if (tags.length > MAX_TAGS) {
    throw invalid(`at most ${MAX_TAGS} tags`);
  }
  try {
    return checkedTags(tags);
  } catch (error) {
    throw invalid(error instanceof Error ? error.message : String(error));
  }
}

/** A fact a caller wrote, with what it copies of its session: the boundary and the filters of a search. */
export function factOf(
  session: Session,
  fields: {
    readonly timelineId: string;
    readonly sourceTurnId: string;
    readonly kind: string;
    readonly statement: string;
    readonly at: Date;
    readonly origin: MemoryOrigin;
    readonly by: AiCaller;
    /** `effectiveAgentRef` of the session: the bound agent's id, else the session's `agentRef`. */
    readonly agentRef: string;
  },
): SessionMemory {
  return newSessionMemory({
    sessionId: session.id,
    timelineId: fields.timelineId,
    sourceTurnId: fields.sourceTurnId,
    kind: fields.kind,
    statement: fields.statement,
    tenant: session.tenant,
    agentRef: fields.agentRef,
    sessionType: session.sessionType,
    ownerId: session.ownerId,
    teamRef: session.teamRef ?? null,
    createdAt: fields.at,
    origin: fields.origin,
    createdBy: fields.by.id,
  });
}

export async function changed(
  env: SessionEnv,
  session: Session,
  action: MemoryChangeAction,
  memoryIds: readonly string[],
  options: {
    readonly by: AiCaller;
    readonly sourceTurnId: string;
    readonly oldStatement?: string | null;
    readonly newStatement?: string | null;
  },
): Promise<void> {
  await env.uow.memories.addChange(
    newSessionMemoryChange({
      sessionId: session.id,
      tenant: session.tenant,
      action,
      memoryIds: [...memoryIds],
      at: env.clock.now(),
      sourceTurnId: options.sourceTurnId,
      oldStatement: options.oldStatement ?? null,
      newStatement: options.newStatement ?? null,
      by: options.by.id,
    }),
  );
}

/**
 * The fact and its session, when the caller may do `action` to the session. A fact of a session the caller may not view
 * (another tenant's, someone else's) is not found, like the session.
 *
 * `lock: true` locks the session, then the fact, read again under its lock: the first read only finds the session, and a
 * concurrent edit may have superseded (or a removal taken) the fact while this one waited for the session.
 */
export async function memoryAndSession(
  env: SessionEnv,
  caller: AiCaller,
  memoryId: string,
  action: SessionAction,
  lock: boolean = false,
): Promise<[SessionMemory, Session]> {
  let found = await env.uow.memories.get(memoryId);
  if (found === null) {
    throw new SessionNotFound("memory_not_found", `no memory ${memoryId}`);
  }
  let session: Session;
  try {
    session = await loadSession(env, found.sessionId, caller, { lock, action });
  } catch (error) {
    if (error instanceof SessionNotFound) {
      throw new SessionNotFound("memory_not_found", `no memory ${memoryId}`);
    }
    throw error;
  }
  if (lock) {
    const relocked = await env.uow.memories.get(memoryId, { lock: true });
    if (relocked === null) {
      throw new SessionNotFound("memory_not_found", `no memory ${memoryId}`);
    }
    found = relocked;
  }
  return [found, session];
}

export async function saidAgain(env: SessionEnv, memory: SessionMemory): Promise<void> {
  const boundary = await boundaryOfSession(env.uow, memory);
  if (boundary !== null) {
    await clear(env.uow, boundary, memory.statement);
  }
}


export function memoryBoundaryKey(boundary: MemoryBoundary): string {
  return memoryBoundaryLockKey(boundary);
}

/** `listSessionMemory` and `getSessionMemory`. */
import type { AiCaller } from "@agent-harness/core/Caller";
import { tagsMatch } from "@agent-harness/core/MemoryTags";
import { SessionAction } from "../Access";
import { sessionMemoryBare } from "../records";
import type { SessionMemory } from "../records";
import { loadSession } from "./Support";
import type { SessionEnv } from "./Support";
import { tagsChecked, memoryAndSession } from "./SessionMemoryShared";

// ── list ───────────────────────────────────────────────────────────────────────

export type ListSessionMemoryInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly includeSuperseded?: boolean;
  /**
   * Only the facts with any (`any`) or all (`all`) of these tags; none: every fact. A superseded fact listed for its
   * history is kept when the fact that replaced it is.
   */
  readonly tags?: readonly string[];
  readonly tagsMode?: "any" | "all";
};

export type ListSessionMemoryOutput = {
  /** Oldest first. */
  readonly items: readonly SessionMemory[];
};

export async function listSessionMemory(
  env: SessionEnv,
  input: ListSessionMemoryInput,
): Promise<ListSessionMemoryOutput> {
  const tags = tagsChecked(input.tags ?? []);
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  let found = [
    ...((input.includeSuperseded ?? false)
      ? await env.uow.memories.ofSession(session.id)
      : await env.uow.memories.active(session.id)),
  ];
  if (tags.length > 0) {
    found = tagged(found, tags, input.tagsMode ?? "any");
  }
  return { items: found.map(sessionMemoryBare) };
}

/** The facts a tag filter keeps, and the earlier versions of each (a listed history goes with the fact that stands). */
function tagged(facts: readonly SessionMemory[], tags: readonly string[], mode: string): SessionMemory[] {
  const byId = new Map(facts.map((fact) => [fact.id, fact] as const));
  const standing = (start: SessionMemory): SessionMemory => {
    let fact = start;
    const seen = new Set([fact.id]);
    for (;;) {
      const later = fact.supersededBy !== null ? byId.get(fact.supersededBy) : undefined;
      if (later === undefined || seen.has(later.id)) {
        return fact;
      }
      fact = later;
      seen.add(fact.id);
    }
  };
  return facts.filter((fact) => tagsMatch(standing(fact).tags, tags, mode));
}

// ── get ────────────────────────────────────────────────────────────────────────

export type GetSessionMemoryInput = { readonly caller: AiCaller; readonly memoryId: string };

/** The fact with its scope, so a host can decide who may change it before it asks to. */
export type GetSessionMemoryOutput = { readonly memory: SessionMemory };

export async function getSessionMemory(env: SessionEnv, input: GetSessionMemoryInput): Promise<GetSessionMemoryOutput> {
  const [found] = await memoryAndSession(env, input.caller, input.memoryId, SessionAction.View);
  return { memory: sessionMemoryBare(found) };
}

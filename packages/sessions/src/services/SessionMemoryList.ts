import type { AiCaller } from "@agent-harness/core/Authoring";
import { tagsMatch } from "@agent-harness/core/MemoryTags";
import { SessionAction } from "../Access";
import { sessionMemoryBare } from "../records";
import type { SessionMemory } from "../records";
import { loadSession } from "./Support";
import type { SessionEnv } from "./Support";
import { tagsChecked, memoryAndSession } from "./SessionMemoryShared";


export type ListSessionMemoryInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly includeSuperseded?: boolean;
  readonly tags?: readonly string[];
  readonly tagsMode?: "any" | "all";
};

export type ListSessionMemoryOutput = {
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


export type GetSessionMemoryInput = { readonly caller: AiCaller; readonly memoryId: string };

export type GetSessionMemoryOutput = { readonly memory: SessionMemory };

export async function getSessionMemory(env: SessionEnv, input: GetSessionMemoryInput): Promise<GetSessionMemoryOutput> {
  const [found] = await memoryAndSession(env, input.caller, input.memoryId, SessionAction.View);
  return { memory: sessionMemoryBare(found) };
}

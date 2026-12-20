
import { checkedTags, MAX_TAGS, mergedTags } from "@agent-harness/core/MemoryTags";
import { SessionRefused } from "../Errors";
import { requireTenantAdmin, type LiftMemoryTombstoneInput } from "./SessionMemoryAdmin";
import type { SessionEnv } from "./Support";

export const MAX_TAGGED_SESSIONS = 500;

export type TagSessionMemoriesInput = {
  readonly tenant: string;
  readonly caller: LiftMemoryTombstoneInput["caller"];
  readonly tags: Readonly<Record<string, readonly string[]>>;
};

export type TagSessionMemoriesOutput = {
  readonly sessions: number;
  readonly memories: number;
};

function sameTags(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((tag, index) => tag === right[index]);
}

export async function tagSessionMemories(
  env: SessionEnv,
  input: TagSessionMemoriesInput,
): Promise<TagSessionMemoriesOutput> {
  requireTenantAdmin(env, input.caller, input.tenant);
  if (input.tenant === "") {
    throw new SessionRefused("invalid_input", "tenant must not be empty");
  }
  const entries = Object.entries(input.tags);
  if (entries.length > MAX_TAGGED_SESSIONS) {
    throw new SessionRefused("invalid_input", `at most ${MAX_TAGGED_SESSIONS} sessions are tagged at once`);
  }
  const checked = new Map<string, readonly string[]>();
  for (const [sessionId, given] of entries) {
    if (given.length < 1 || given.length > MAX_TAGS) {
      throw new SessionRefused("invalid_input", `each session gets 1 to ${MAX_TAGS} tags`);
    }
    try {
      checked.set(sessionId, checkedTags(given));
    } catch (error) {
      throw new SessionRefused("invalid_input", error instanceof Error ? error.message : String(error));
    }
  }
  const uow = env.uow;
  const theirs = await uow.sessions.teamsOf(input.tenant, [...checked.keys()]);
  let sessions = 0;
  let memories = 0;
  for (const [sessionId, tags] of checked) {
    if (!theirs.has(sessionId)) {
      continue;
    }
    let changed = 0;
    for (const fact of await uow.memories.ofSession(sessionId)) {
      const union = mergedTags(fact.tags, tags);
      if (!sameTags(union, fact.tags)) {
        await uow.memories.setTags(fact.id, union);
        changed += 1;
      }
    }
    memories += changed;
    sessions += changed > 0 ? 1 : 0;
  }
  return { sessions, memories };
}

/**
 * Tags given to a session's facts after they were kept: `tagSessionMemories` (specs/session-memory-search/tags.md).
 *
 * A coding turn tags what it extracts with its workspace's repositories (`repo:owner/name`) from then on; facts kept
 * before that have none. A client that knows which repositories each session worked in backfills them here, once:
 *
 * - **Tags are added, never taken**: each fact of the session (its history included) keeps its own tags and gains the
 *   given ones, normalised (`mergedTags`). A fact that has them already is not written, so a repeat changes nothing.
 * - **Only the tenant's sessions**: another tenant's, or an unknown id, is left out (not refused).
 * - **No change is recorded and nothing is embedded or resolved again.**
 */

import { checkedTags, MAX_TAGS, mergedTags } from "@agent-harness/core/MemoryTags";
import { SessionRefused } from "../Errors";
import { requireTenantAdmin, type LiftMemoryTombstoneInput } from "./SessionMemoryAdmin";
import type { SessionEnv } from "./Support";

/** The most sessions one call tags: one unit. */
export const MAX_TAGGED_SESSIONS = 500;

export type TagSessionMemoriesInput = {
  /** The host's: a service passes its connection's, never a client's word. */
  readonly tenant: string;
  /** Must administer the tenant (`canAdminTenant`), or the call is refused `memory_admin_forbidden`. */
  readonly caller: LiftMemoryTombstoneInput["caller"];
  /** Session id to the tags each of its facts gains (1 to `MAX_TAGS` each). */
  readonly tags: Readonly<Record<string, readonly string[]>>;
};

export type TagSessionMemoriesOutput = {
  /** Of the tenant's sessions asked about, how many had a fact that gained a tag. */
  readonly sessions: number;
  /** Facts that gained a tag. */
  readonly memories: number;
};

function sameTags(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((tag, index) => tag === right[index]);
}

/** Add each session's tags to every fact it kept that lacks one of them. Does not commit. */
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
  // the tenant's sessions only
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

/** `importSessionMemories`: facts brought in, idempotent on their key. */
import type { AiCaller } from "@agent-harness/core/Caller";
import { SessionAction } from "../Access";
import { effectiveAgentRef } from "../EffectiveAgent";
import { SessionRefused } from "../Errors";
import { MemoryChangeAction, MemoryOrigin, sessionMemoryBare } from "../records";
import type { SessionMemory } from "../records";
import { loadSession, timelineOf } from "./Support";
import type { SessionEnv } from "./Support";
import { invalid, requireText, tagsChecked, factOf, changed, saidAgain } from "./SessionMemoryShared";
import { checkedKind, checkedLabelTags } from "./SessionMemoryLabels";

// ── import ─────────────────────────────────────────────────────────────────────

/**
 * One fact a client brings in, with what it keeps of where it came from: its own key (an import asked again is the same
 * fact), when it was made, its tags, and the key of the fact that superseded it (in this import or an earlier one into the
 * same session).
 */
export type ImportedFact = {
  /** 1 to 200 characters. */
  readonly externalKey: string;
  readonly kind: string;
  readonly statement: string;
  readonly tags?: readonly string[];
  /** When it was first kept; now when left out. */
  readonly createdAt?: Date | null;
  readonly supersededByKey?: string | null;
};

export type ImportSessionMemoriesInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  /** The branch they are about; the active one when left out. */
  readonly timelineId?: string | null;
  /** 1 to 500. */
  readonly items: readonly ImportedFact[];
};

export type ImportSessionMemoriesOutput = {
  /** `[externalKey, the fact, whether this import made it]`. */
  readonly items: readonly (readonly [string, SessionMemory, boolean])[];
};

/**
 * Facts brought into a session, as `addSessionMemory` adds one (a person's: `manual`, by the caller, its kind one the
 * session may keep, the timeline's head its source turn, a tombstone of its statement cleared, one `added` change), each
 * idempotent on its `externalKey` in the session. Embedding and resolution follow as for an added fact.
 */
export async function importSessionMemories(
  env: SessionEnv,
  input: ImportSessionMemoriesInput,
): Promise<ImportSessionMemoriesOutput> {
  if (input.items.length < 1 || input.items.length > 500) {
    throw invalid("an import holds 1 to 500 facts");
  }
  for (const item of input.items) {
    if (item.externalKey.length < 1 || item.externalKey.length > 200) {
      throw invalid("externalKey must be 1 to 200 characters");
    }
    if (item.kind === "" || item.statement === "") {
      throw invalid("kind and statement are required");
    }
    if (item.supersededByKey !== null && item.supersededByKey !== undefined) {
      requireText("supersededByKey", item.supersededByKey);
    }
  }
  const itemTags = input.items.map((item) => tagsChecked(item.tags ?? []));
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Admin });
  const kindOf: string[] = [];
  for (const item of input.items) {
    kindOf.push(await checkedKind(env, session, item.kind, input.caller));
  }
  const tagsOf: (readonly string[])[] = [];
  for (const tags of itemTags) {
    tagsOf.push(await checkedLabelTags(env, session, tags, input.caller));
  }
  const timeline = await timelineOf(env, session, input.timelineId);
  const head = await env.uow.timelines.head(timeline.id);
  if (head === null) {
    throw new SessionRefused(
      "nothing_to_remember_from",
      "a fact is kept with the turn it came from, and this branch has none",
    );
  }
  const out: [string, SessionMemory, boolean][] = [];
  const made: SessionMemory[] = [];
  for (const [index, item] of input.items.entries()) {
    const seen = await env.uow.memories.byExternalKey(session.id, item.externalKey);
    if (seen !== null) {
      out.push([item.externalKey, seen, false]);
      continue;
    }
    const memory = factOf(session, {
      timelineId: timeline.id,
      sourceTurnId: head.id,
      kind: kindOf[index] ?? item.kind,
      statement: item.statement,
      at: item.createdAt ?? env.clock.now(),
      origin: MemoryOrigin.Manual,
      by: input.caller,
      agentRef: await effectiveAgentRef(env.uow, session.id, session.agentRef),
    });
    memory.tags = [...(tagsOf[index] ?? [])];
    memory.externalKey = item.externalKey;
    await env.uow.memories.add(memory);
    await saidAgain(env, memory);
    made.push(memory);
    out.push([item.externalKey, memory, true]);
  }
  // supersession by key, once every fact of the import is there
  for (const item of input.items) {
    if (item.supersededByKey === null || item.supersededByKey === undefined) {
      continue;
    }
    const fact = await env.uow.memories.byExternalKey(session.id, item.externalKey);
    const newer = await env.uow.memories.byExternalKey(session.id, item.supersededByKey);
    if (fact !== null && newer !== null && fact.supersededBy === null && fact.id !== newer.id) {
      await env.uow.memories.setSupersededBy(fact.id, newer.id, null);
    }
  }
  if (made.length > 0) {
    await changed(
      env,
      session,
      MemoryChangeAction.Added,
      made.map((memory) => memory.id),
      { by: input.caller, sourceTurnId: head.id },
    );
  }
  return { items: out.map(([key, fact, created]) => [key, sessionMemoryBare(fact), created] as const) };
}

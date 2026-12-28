import type { AiCaller } from "@agent-harness/core/Authoring";
import { SessionAction } from "../Access";
import { effectiveAgentRef } from "../EffectiveAgent";
import { SessionRefused } from "../Errors";
import { MemoryChangeAction, MemoryOrigin, sessionMemoryBare } from "../records";
import type { SessionMemory } from "../records";
import { loadSession, timelineOf } from "./Support";
import type { SessionEnv } from "./Support";
import { invalid, requireText, tagsChecked, factOf, changed, saidAgain } from "./SessionMemoryShared";
import { checkedKind, checkedLabelTags } from "./SessionMemoryLabels";


export type ImportedFact = {
  readonly externalKey: string;
  readonly kind: string;
  readonly statement: string;
  readonly tags?: readonly string[];
  readonly createdAt?: Date | null;
  readonly supersededByKey?: string | null;
};

export type ImportSessionMemoriesInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly timelineId?: string | null;
  readonly items: readonly ImportedFact[];
};

export type ImportSessionMemoriesOutput = {
  readonly items: readonly (readonly [string, SessionMemory, boolean])[];
};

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

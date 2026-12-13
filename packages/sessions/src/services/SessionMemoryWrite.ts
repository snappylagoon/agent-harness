/** `addSessionMemory` and `editSessionMemory`: a fact a person wrote, and a supersession. */
import { type AiCaller, OPERATIONS } from "@agent-harness/core";
import { SessionAction } from "../Access";
import { latestRunOf, recordPersonRun } from "../OperationRuns";
import { effectiveAgentRef } from "../EffectiveAgent";
import { SessionRefused } from "../Errors";
import { MemoryChangeAction, MemoryOrigin, VectorOwnerKind, sessionMemoryBare } from "../records";
import type { Session, SessionMemory } from "../records";
import { loadSession, timelineOf } from "./Support";
import type { SessionEnv } from "./Support";
import { invalid, requireText, tagsChecked, factOf, changed, memoryAndSession, saidAgain } from "./SessionMemoryShared";
import { checkedKind, checkedLabelTags } from "./SessionMemoryLabels";

// ── add ────────────────────────────────────────────────────────────────────────

export type AddSessionMemoryInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly kind: string;
  readonly statement: string;
  /** The branch it is about; the active one when left out. */
  readonly timelineId?: string | null;
};

export type AddSessionMemoryOutput = { readonly memory: SessionMemory };

export async function addSessionMemory(env: SessionEnv, input: AddSessionMemoryInput): Promise<AddSessionMemoryOutput> {
  requireText("kind", input.kind);
  requireText("statement", input.statement);
  if (input.kind === "" || input.statement === "") {
    throw invalid("kind and statement are required");
  }
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Admin });
  const kind = await checkedKind(env, session, input.kind, input.caller);
  const timeline = await timelineOf(env, session, input.timelineId);
  const head = await env.uow.timelines.head(timeline.id);
  if (head === null) {
    throw new SessionRefused(
      "nothing_to_remember_from",
      "a fact is kept with the turn it came from, and this branch has none",
    );
  }
  const memory = factOf(session, {
    timelineId: timeline.id,
    sourceTurnId: head.id,
    kind,
    statement: input.statement,
    at: env.clock.now(),
    origin: MemoryOrigin.Manual,
    by: input.caller,
    agentRef: await effectiveAgentRef(env.uow, session.id, session.agentRef),
  });
  await env.uow.memories.add(memory);
  await saidAgain(env, memory);
  await personFact(env, session, memory, null);
  await changed(env, session, MemoryChangeAction.Added, [memory.id], { by: input.caller, sourceTurnId: head.id });
  return { memory: sessionMemoryBare(memory) };
}

/**
 * A fact a person wrote or edited, as a run of `memory.extract` (`decidedBy: person`, no attempt): the history of the aspect is one
 * query whoever made the fact. An edit supersedes the run that made the fact it replaces (the newest run naming it in its refs).
 */
async function personFact(env: SessionEnv, session: Session, fact: SessionMemory, replaces: string | null): Promise<void> {
  const prior =
    replaces === null
      ? null
      : await latestRunOf(env.uow, session.id, OPERATIONS["memory.extract"].id, (run) => Array.isArray(run.refs["memoryIds"]) && (run.refs["memoryIds"] as unknown[]).includes(replaces));
  await recordPersonRun(env.uow, {
    tenant: session.tenant,
    sessionId: session.id,
    timelineId: fact.timelineId,
    operation: OPERATIONS["memory.extract"].id,
    result: { items: [{ kind: fact.kind, text: fact.statement, fromMessages: [], tags: fact.tags }] },
    refs: { memoryIds: [fact.id], ...(replaces === null ? {} : { replaced: replaces }) },
    supersedesRunId: prior?.id ?? null,
    at: env.clock.now(),
  });
}

// ── edit ───────────────────────────────────────────────────────────────────────

export type EditSessionMemoryInput = {
  readonly caller: AiCaller;
  readonly memoryId: string;
  /** Left out: the fact's own. */
  readonly statement?: string | null;
  /** Left out: the fact's own. */
  readonly kind?: string | null;
  /** The fact's tags, all of them (a person's `repo:` included); left out: the fact's own. `[]` takes every tag off. */
  readonly tags?: readonly string[] | null;
};

export type EditSessionMemoryOutput = {
  /** The fact that stands now. */
  readonly memory: SessionMemory;
  /** The fact it superseded. */
  readonly replaced: string;
};

/** The fact that stands where `memory` stood: the end of its `supersededBy` chain (a fact removed since ends it). */
async function currentOf(env: SessionEnv, memory: SessionMemory): Promise<string> {
  let current = memory;
  const seen = new Set([memory.id]);
  while (current.supersededBy !== null && !seen.has(current.supersededBy)) {
    const later = await env.uow.memories.get(current.supersededBy);
    if (later === null) {
      return current.supersededBy;
    }
    current = later;
    seen.add(current.id);
  }
  return current.id;
}

/**
 * A new fact in the old one's place, in the caller's unit: same session, timeline and source turn, `edited` by the caller,
 * no vector yet; the old one `supersededBy` it. Only a fact nobody superseded can be edited.
 */
export async function editSessionMemory(
  env: SessionEnv,
  input: EditSessionMemoryInput,
): Promise<EditSessionMemoryOutput> {
  requireText("statement", input.statement);
  requireText("kind", input.kind);
  const givenTags = input.tags !== null && input.tags !== undefined ? tagsChecked(input.tags) : null;
  const statement = input.statement ?? null;
  const kindGiven = input.kind ?? null;
  if (statement === null && kindGiven === null && givenTags === null) {
    throw new SessionRefused("nothing_to_edit", "give a new statement, a new kind, new tags, or more than one");
  }
  const [old, session] = await memoryAndSession(env, input.caller, input.memoryId, SessionAction.Admin, true);
  if (old.supersededBy !== null) {
    const current = await currentOf(env, old);
    throw new SessionRefused(
      "memory_superseded",
      `memory ${old.id} was superseded; the fact that stands now is ${current}`,
      { current_memory_id: current },
    );
  }
  const kind = kindGiven !== null ? await checkedKind(env, session, kindGiven, input.caller) : old.kind;
  const newTags = givenTags !== null ? await checkedLabelTags(env, session, givenTags, input.caller) : null;
  const edited = factOf(session, {
    timelineId: old.timelineId,
    sourceTurnId: old.sourceTurnId,
    kind,
    statement: statement ?? old.statement,
    at: env.clock.now(),
    origin: MemoryOrigin.Edited,
    by: input.caller,
    agentRef: await effectiveAgentRef(env.uow, session.id, session.agentRef),
  });
  // the same words stand where the old one stood, in its cluster, with its vector; other words are not what that cluster says (a
  // removal everywhere would take the others' copies of the old statement): it leaves it, and the embedder resolves it afresh
  edited.clusterId = edited.statement === old.statement ? old.clusterId : null;
  edited.embeddingModel = edited.statement === old.statement ? old.embeddingModel : null;
  // a person's tags are what they set
  edited.tags = newTags ?? old.tags;
  await env.uow.memories.add(edited);
  if (edited.statement === old.statement) {
    // the same words: the same vector
    await env.uow.vectors.copyOwner(VectorOwnerKind.MemoryFact, old.id, edited.id, edited.sessionId);
  }
  old.supersededBy = edited.id;
  await env.uow.memories.save(old);
  await saidAgain(env, edited);
  await personFact(env, session, edited, old.id);
  await changed(env, session, MemoryChangeAction.Edited, [edited.id, old.id], {
    by: input.caller,
    sourceTurnId: old.sourceTurnId,
    oldStatement: old.statement,
    newStatement: edited.statement,
  });
  return { memory: sessionMemoryBare(edited), replaced: old.id };
}

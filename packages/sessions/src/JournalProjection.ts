/**
 * What a run of an operation projects: the current-state rows written from it, in the transaction of its event.
 *
 * The domain tables (the session's title, its memories, its summaries) stay the current state; the run (`OperationRuns.ts`) is
 * the history, and the table says which run wrote it. A projection subscribes to the run by its operation, never to an event of
 * its own:
 *
 * | Operation | Projection (when the run is `ok`) |
 * |---|---|
 * | `title.generate` | `sessions.title` and `title_run_id`, when the policy keeps a title: a run replaces a missing title or one the first sentence made, never another run's or a person's; a manual run (a person asked for it) always |
 * | `memory.extract` | `SessionMemory` rows for a fact of an allowed kind not already kept, nor given to the turn from memory, nor removed everywhere in its boundary, and one `extracted` change; past `maxItems` the oldest are superseded |
 * | `summaries.session` | a `SessionSummary` revision on the turn's timeline, naming the last turn it covers |
 * | `summaries.turn` | a `SessionTurnSummary` on the turn's timeline, screened, one per turn and timeline |
 * | `memory.recall`, `memory.resolve`, `decisions.*`, `permission.check`, `catalogue.select` | none: the run is the record (its `result` and `refs`), read through `operationRuns` |
 *
 * The ids a projection makes come back to the persister, which keeps them as the run's `refs`.
 */

import { z } from "zod";

import { givenStatements } from "@agent-harness/agent/records/Recall";
import { PROJECT_ORCHESTRATOR_TITLE, REPO_PREFIX, mergedTags, modelTags, normalTag, aiMessageText, OPERATIONS, normalStatement } from "@agent-harness/core";
import { AiFactsSchema, AiTitleSchema, AiTurnSummarySchema } from "@agent-harness/core/operations/Results";
import type { AiFact } from "@agent-harness/core/operations/Results";
import { OperationDecidedBy, OperationRunStatus, OperationTrigger } from "@agent-harness/core/operations/Run";
import type { OperationRun } from "@agent-harness/core/operations/Run";
import { FIRST_SENTENCE } from "@agent-harness/core/operations/Title";
import { effectiveAgentRef } from "./EffectiveAgent";
import type { JournalPolicy } from "./JournalPolicy";
import { boundaryOfScope, tombstoned } from "./MemoryTombstones";
import { MemoryChangeAction, type SessionMemory, newSessionMemory, newSessionMemoryChange } from "./records/Memory";
import { MemoryLabelOrigin, MemoryLabelPurpose, newSessionMemoryLabel } from "./records/MemoryLabel";
import { MemoryLabelsMode } from "./records/Settings";
import { memoryLabelsOf, registerMemoryLabel } from "./services/SessionMemoryLabels";
import { SummaryTrigger, newSessionSummary, newSessionTurnSummary } from "./records/Summary";
import { VectorOwnerKind, newEmbeddingJob } from "./records/Embedding";
import type { SessionTurn } from "./records/Turn";
import type { ISessionUnitOfWork } from "./repositories";
import { type Screen, redactedText } from "./TurnCause";
import type { OfferingPrices } from "./Usage";

/** What the projections of one turn's journal read: the rows it is about, copied as plain values, and its policy. */
export type ProjectionScope = {
  readonly uow: ISessionUnitOfWork;
  readonly policy: JournalPolicy;
  readonly sessionId: string;
  readonly turnId: string;
  readonly tenant: string;
  // What an extracted fact copies of its session (a session never changes them): a search's boundary and filters.
  readonly agentRef: string;
  readonly sessionType: string;
  readonly ownerId: string;
  readonly teamRef: string | null;
  readonly embeddingModel: string | null;
  readonly screen: Screen | null;
  // The catalogue's prices: what each attempt of a run is priced by when it is written to the usage ledger.
  readonly offering: OfferingPrices | null;
  // What a summary written from this scope is said to have been triggered by: the graph's node (tokens), or a person (manual).
  readonly summaryTrigger: SummaryTrigger;
  // Days an attempt keeps its `features` (`operationRetention`, default `DEFAULT_OPERATION_RETENTION_DAYS`); 0 keeps none.
  readonly operationRetention?: number;
};

/** The ids a projection made, for the run's `refs`. */
export type ProjectedRefs = Readonly<Record<string, unknown>>;

type Spent = { readonly inputTokens: number; readonly outputTokens: number };

/** What the summary projection reads of a `summaries.session` run: the node's `AiSummary`, or a person's compaction (the same four fields). */
const SummaryResultSchema = z.looseObject({
  text: z.string(),
  covers: z.array(z.string()),
  address: z.string(),
  usage: z.looseObject({ inputTokens: z.number(), outputTokens: z.number() }),
});

/** Write what `run` projects (nothing for a run that made no result, or whose operation has no table). */
export async function projectRun(scope: ProjectionScope, run: OperationRun): Promise<ProjectedRefs> {
  if (run.status !== OperationRunStatus.Ok || run.result === null) {
    return {};
  }
  const policy = scope.policy;
  switch (run.operation) {
    case OPERATIONS["title.generate"].id: {
      const made = AiTitleSchema.safeParse(run.result);
      return made.success && (policy.title || run.trigger === OperationTrigger.Manual) ? await title(scope, run, made.data.text) : {};
    }
    case OPERATIONS["summaries.session"].id: {
      const made = SummaryResultSchema.safeParse(run.result);
      return made.success && policy.summary && policy.timelineId !== null ? await summary(scope, run, made.data, policy.timelineId) : {};
    }
    case OPERATIONS["summaries.turn"].id: {
      const made = AiTurnSummarySchema.safeParse(run.result);
      return made.success && policy.turnSummary && policy.timelineId !== null ? await turnSummary(scope, made.data, policy.timelineId) : {};
    }
    case OPERATIONS["memory.extract"].id: {
      const made = AiFactsSchema.safeParse(run.result);
      return made.success && policy.memory && policy.timelineId !== null ? await facts(scope, made.data.items, policy.timelineId, run.finishedAt ?? run.startedAt) : {};
    }
    default:
      // the run is the record
      return {};
  }
}

/**
 * Name the session: a run's title replaces a missing one, the Orchestrator's placeholder (`PROJECT_ORCHESTRATOR_TITLE`), or one the first sentence made (that run's result address is
 * `FIRST_SENTENCE`), and nothing else: another run's title and a person's rename stand. A manual run is a person's decision
 * (`/rename` with no title) and always replaces. It is stored through the host's screen (`redactedText`): redacted when there is
 * one, whole when not, not stored when the screen threw. The session row names the run (`title_run_id`).
 */
async function title(scope: ProjectionScope, run: OperationRun, text: string): Promise<ProjectedRefs> {
  // a title is stored text: the host's screen, when it has one, redacts it; a screen that threw leaves the session as it was
  const screened = redactedText(text, scope.screen);
  if (screened === null) {
    console.warn(`the title of session ${scope.sessionId} is not kept: the host's screen failed on it`);
    return {};
  }
  const session = await scope.uow.sessions.get(scope.sessionId);
  if (session === null) {
    return {};
  }
  if (run.trigger !== OperationTrigger.Manual && session.title !== null && !placeholderTitle(session) && !(await madeByFirstSentence(scope, session.titleRunId))) {
    return {};
  }
  await scope.uow.sessions.setTitle(scope.sessionId, screened, run.id);
  return { titleSet: true };
}

/** The title a project's Orchestrator is created with and no run has set: a name to start from, not a title anyone chose, so a run's title replaces it. */
function placeholderTitle(session: { readonly title: string | null; readonly titleRunId: string | null }): boolean {
  return session.titleRunId === null && session.title === PROJECT_ORCHESTRATOR_TITLE;
}

/** Whether the run that set the title was the first sentence (a model's, a person's or an unknown run is final). */
async function madeByFirstSentence(scope: ProjectionScope, runId: string | null): Promise<boolean> {
  const prior = runId === null ? null : await scope.uow.operationRuns.get(runId);
  if (prior === null || prior.decidedBy !== OperationDecidedBy.Executor) {
    return false;
  }
  const result = prior.result as { address?: unknown } | null;
  return result !== null && typeof result === "object" && result.address === FIRST_SENTENCE;
}

async function summary(
  scope: ProjectionScope,
  run: OperationRun,
  made: { readonly text: string; readonly covers: readonly string[]; readonly address: string; readonly usage: Spent },
  timelineId: string,
): Promise<ProjectedRefs> {
  // The summary message the node appended just before its run, when the run names it: its text says what it is; else the run's.
  const messageId = typeof run.refs["summaryMessageId"] === "string" ? run.refs["summaryMessageId"] : null;
  const stored = messageId === null ? null : await scope.uow.messages.get(scope.turnId, messageId);
  const covered: SessionTurn[] = [];
  for (const turnId of await scope.uow.messages.turnsOf([...made.covers])) {
    const turn = await scope.uow.turns.get(turnId);
    if (turn !== null) {
      covered.push(turn);
    }
  }
  const through = covered.length > 0 ? covered.reduce((a, b) => (b.depth > a.depth ? b : a)).id : scope.turnId;
  const latest = await scope.uow.summaries.latest(scope.sessionId, timelineId);
  const added = newSessionSummary({
    sessionId: scope.sessionId,
    timelineId,
    throughTurnId: through,
    revision: (latest !== null ? latest.revision : 0) + 1,
    trigger: run.trigger === OperationTrigger.Manual ? SummaryTrigger.Manual : scope.summaryTrigger,
    content: stored !== null ? aiMessageText(stored.message) : made.text,
    producedBy: made.address,
    tokenCount: made.usage.outputTokens,
    replacedTokenCount: made.usage.inputTokens,
    turnsCovered: covered.length,
  });
  await scope.uow.summaries.add(added);
  return { summaryId: added.id, summaryRevision: added.revision };
}

/**
 * The turn's summary on this branch, stored whole (`redactedText`): the host's screen, when there is one, only redacts it;
 * its absence never drops the summary. Not written when the screen threw (fail closed). One per turn and timeline: a turn
 * that has one keeps it.
 */
async function turnSummary(
  scope: ProjectionScope,
  made: { readonly text: string; readonly address: string; readonly usage: Spent },
  timelineId: string,
): Promise<ProjectedRefs> {
  if ((await scope.uow.summaries.turnSummary(scope.turnId, timelineId)) !== null) {
    return {};
  }
  const content = redactedText(made.text, scope.screen);
  if (content === null) {
    console.warn(`the summary of turn ${scope.turnId} is not kept: the host's screen failed on it`);
    return {};
  }
  const kept = newSessionTurnSummary({
    turnId: scope.turnId,
    timelineId,
    sessionId: scope.sessionId,
    tenant: scope.tenant,
    content,
    producedBy: made.address,
    tokenCount: made.usage.outputTokens,
    replacedTokenCount: made.usage.inputTokens,
  });
  await scope.uow.summaries.addTurnSummary(kept);
  if (scope.embeddingModel !== null) {
    await scope.uow.embeddingJobs.enqueue(
      newEmbeddingJob({ ownerKind: VectorOwnerKind.TurnSummary, ownerId: kept.id, tenant: scope.tenant, model: scope.embeddingModel }),
    );
  }
  return { turnSummaryId: kept.id };
}

/**
 * What the extraction may keep of a fact's labels (docs/MEMORY.md, "Labels"), decided once for the turn from the registry and the
 * mode. `kind` returns the kind to keep, or null to drop the fact (a kind the list or the registry does not allow); `tags` returns
 * the tags to keep. In mode `create` a name that is not in the registry is added to it (origin `model`), here, in the turn's unit.
 */
async function labelRules(scope: ProjectionScope): Promise<{
  readonly kind: (kind: string) => Promise<string | null>;
  readonly tags: (tags: readonly string[]) => Promise<string[]>;
}> {
  const mode = scope.policy.memoryLabelsMode;
  const closed = scope.policy.memoryKinds === null ? null : new Set(scope.policy.memoryKinds);
  const labels = new Map(await memoryLabelsOf(scope.uow, scope.tenant));
  const add = async (name: string, purpose: MemoryLabelPurpose): Promise<void> => {
    await registerMemoryLabel(scope.uow, scope.tenant, name, purpose, MemoryLabelOrigin.Model, null);
    labels.set(name, newSessionMemoryLabel({ tenant: scope.tenant, name, purpose, origin: MemoryLabelOrigin.Model }));
  };
  return {
    kind: async (kind) => {
      if (closed !== null) {
        return closed.has(kind) ? kind : null;
      }
      const name = normalTag(kind);
      if (name === null || name.startsWith(REPO_PREFIX)) {
        return null;
      }
      const held = labels.get(name);
      if (held !== undefined) {
        return held.purpose === MemoryLabelPurpose.Category ? name : null;
      }
      if (mode !== MemoryLabelsMode.Create) {
        return null;
      }
      await add(name, MemoryLabelPurpose.Category);
      return name;
    },
    tags: async (proposed) => {
      if (mode === MemoryLabelsMode.Off) {
        return [];
      }
      const kept: string[] = [];
      for (const tag of modelTags(proposed)) {
        if (!labels.has(tag)) {
          if (mode !== MemoryLabelsMode.Create) {
            continue;
          }
          await add(tag, MemoryLabelPurpose.Tag);
        }
        kept.push(tag);
      }
      return kept;
    },
  };
}

async function facts(scope: ProjectionScope, items: readonly AiFact[], timelineId: string, at: Date): Promise<ProjectedRefs> {
  const rules = await labelRules(scope);
  const kept = new Set((await scope.uow.memories.active(scope.sessionId)).map((memory) => normalStatement(memory.statement)));
  // What the turn was given from memory (its recall, its `memory` (op `search`) results) is known, not learned.
  const turn = (await scope.uow.messages.ofTurns([scope.turnId])).map((stored) => stored.message);
  for (const statement of givenStatements(turn)) {
    kept.add(normalStatement(statement));
  }
  const fresh = items.filter((item) => !kept.has(normalStatement(item.text)));
  // Removed everywhere in this boundary (a tombstone): not kept again. No lock here; resolution checks again under the
  // boundary's lock, for a removal that commits while this turn writes.
  for (const statement of await tombstonedAmong(scope, fresh.map((item) => item.text))) {
    kept.add(statement);
  }
  const added: SessionMemory[] = [];
  for (const item of items) {
    if (kept.has(normalStatement(item.text))) {
      continue;
    }
    // a kind the list or the registry does not allow: the fact is not kept (and nothing of it is registered)
    const kind = await rules.kind(item.kind);
    if (kind === null) {
      continue;
    }
    kept.add(normalStatement(item.text));
    const memory = newSessionMemory({
      sessionId: scope.sessionId,
      timelineId,
      sourceTurnId: scope.turnId,
      kind,
      statement: item.text,
      createdAt: at,
      tenant: scope.tenant,
      agentRef: await effectiveAgentRef(scope.uow, scope.sessionId, scope.agentRef),
      sessionType: scope.sessionType,
      ownerId: scope.ownerId,
      teamRef: scope.teamRef,
      tags: mergedTags(await rules.tags(item.tags), scope.policy.memoryTags),
    });
    await scope.uow.memories.add(memory);
    added.push(memory);
  }
  if (added.length > 0) {
    // By no one: the turn's graph found them.
    await scope.uow.memories.addChange(
      newSessionMemoryChange({
        sessionId: scope.sessionId,
        tenant: scope.tenant,
        action: MemoryChangeAction.Extracted,
        memoryIds: added.map((memory) => String(memory.id)),
        at,
        sourceTurnId: scope.turnId,
      }),
    );
  }
  const refs = { memoryIds: added.map((memory) => String(memory.id)) };
  const limit = scope.policy.maxItems;
  if (limit === null || added.length === 0) {
    return refs;
  }
  const addedIds = new Set(added.map((memory) => memory.id));
  const older = (await scope.uow.memories.active(scope.sessionId)).filter((memory) => !addedIds.has(memory.id));
  const newest = added[added.length - 1] as SessionMemory;
  for (const memory of older.slice(0, Math.max(0, older.length + added.length - limit))) {
    // The newest fact stands where the oldest were.
    await scope.uow.memories.setSupersededBy(memory.id, newest.id, null);
  }
  return refs;
}

/** The `normalStatement`s among `statements` that a tombstone of this session's sharing boundary holds. */
async function tombstonedAmong(scope: ProjectionScope, statements: string[]): Promise<ReadonlySet<string>> {
  if (statements.length === 0) {
    return new Set();
  }
  const boundary = await boundaryOfScope(scope.uow, {
    tenant: scope.tenant,
    agentRef: await effectiveAgentRef(scope.uow, scope.sessionId, scope.agentRef),
    sessionType: scope.sessionType,
    ownerId: scope.ownerId,
    teamRef: scope.teamRef,
  });
  return boundary !== null ? await tombstoned(scope.uow, boundary, statements) : new Set();
}

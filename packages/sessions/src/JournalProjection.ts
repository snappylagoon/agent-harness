
import { z } from "zod";

import { AiContextCompactedExtension, type AiContextCompacted } from "@agent-harness/agent/Authoring";
import { givenStatements } from "@agent-harness/agent/Authoring";
import { REPO_PREFIX, aiMessageExtensions, type AiMessage, mergedTags, modelTags, normalTag, aiMessageText, OPERATIONS, normalStatement } from "@agent-harness/core";
import { AiFactsSchema, AiTitleSchema, AiTurnSummarySchema } from "@agent-harness/core/Authoring";
import type { AiFact } from "@agent-harness/core/Authoring";
import { OperationRunStatus, OperationTrigger } from "@agent-harness/core/Authoring";
import type { OperationRun } from "@agent-harness/core/Authoring";
import { FIRST_SENTENCE } from "@agent-harness/core/Authoring";
import { hasFinalTitle, hasPlaceholderTitle } from "./AutomaticTitle";
import { effectiveAgentRef } from "./EffectiveAgent";
import type { JournalPolicy } from "./JournalPolicy";
import { boundaryOfScope, tombstoned } from "./MemoryTombstones";
import { MemoryChangeAction, type SessionMemory, newSessionMemory, newSessionMemoryChange } from "./records/Memory";
import { MemoryLabelOrigin, MemoryLabelPurpose, newSessionMemoryLabel } from "./records/MemoryLabel";
import { MemoryLabelsMode } from "./records/Settings";
import { memoryLabelsOf, registerMemoryLabel } from "./services/SessionMemoryLabels";
import { SummaryTrigger, newSessionSummary } from "./records/Summary";
import { SeparatorKind, type TurnSeparator, appendTurnSeparator } from "./Separators";
import { VectorOwnerKind, newEmbeddingJob } from "./records/Embedding";
import type { SessionTurn } from "./records/Turn";
import type { ISessionUnitOfWork } from "./repositories";
import { type Screen, redactedText } from "./TurnCause";
import type { OfferingPrices } from "./Usage";

export type ProjectionScope = {
  readonly uow: ISessionUnitOfWork;
  readonly policy: JournalPolicy;
  readonly sessionId: string;
  readonly turnId: string;
  readonly tenant: string;
  readonly agentRef: string;
  readonly sessionType: string;
  readonly ownerId: string;
  readonly teamRef: string | null;
  readonly embeddingModel: string | null;
  readonly screen: Screen | null;
  readonly offering: OfferingPrices | null;
  readonly summaryTrigger: SummaryTrigger;
  readonly operationRetention?: number;
  readonly onSeparator?: ((separator: TurnSeparator) => Promise<void> | void) | null;
};

export type ProjectedRefs = Readonly<Record<string, unknown>>;

type Spent = { readonly inputTokens: number; readonly outputTokens: number };

const SummaryResultSchema = z.looseObject({
  text: z.string(),
  covers: z.array(z.string()),
  address: z.string(),
  usage: z.looseObject({ inputTokens: z.number(), outputTokens: z.number() }),
  tokensBefore: z.number().int().min(0).nullable().optional(),
  tokensAfter: z.number().int().min(0).nullable().optional(),
});

export async function projectRun(scope: ProjectionScope, run: OperationRun): Promise<ProjectedRefs> {
  if (run.status !== OperationRunStatus.Ok || run.result === null) {
    return {};
  }
  const policy = scope.policy;
  switch (run.operation) {
    case OPERATIONS["title.generate"].id: {
      const made = AiTitleSchema.safeParse(run.result);
      return made.success && (policy.title || run.trigger === OperationTrigger.Manual) ? await title(scope, run, made.data.text, made.data.address) : {};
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
      return {};
  }
}

async function title(scope: ProjectionScope, run: OperationRun, text: string, address: string): Promise<ProjectedRefs> {
  const screened = redactedText(text, scope.screen);
  if (screened === null) {
    console.warn(`the title of session ${scope.sessionId} is not kept: the host's screen failed on it`);
    return {};
  }
  const session = await scope.uow.sessions.get(scope.sessionId, { lock: true });
  if (session === null) {
    return {};
  }
  if (run.trigger !== OperationTrigger.Manual) {
    if (address === FIRST_SENTENCE && session.title !== null && !hasPlaceholderTitle(session)) return {};
    if (await hasFinalTitle(scope.uow, session)) return {};
  }
  await scope.uow.sessions.setTitle(scope.sessionId, screened, run.id);
  return { titleSet: true };
}

async function summary(
  scope: ProjectionScope,
  run: OperationRun,
  made: {
    readonly text: string;
    readonly covers: readonly string[];
    readonly address: string;
    readonly usage: Spent;
    readonly tokensBefore?: number | null | undefined;
    readonly tokensAfter?: number | null | undefined;
  },
  timelineId: string,
): Promise<ProjectedRefs> {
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
  const target = await scope.uow.turns.get(scope.turnId);
  if (target !== null) {
    const existingMessages = await scope.uow.messages.ofTurns([scope.turnId]);
    const hasAssistantWork = existingMessages.some((entry) => entry.message.role.value === "assistant");
    const placement =
      added.trigger === SummaryTrigger.Manual
        ? "after"
        : hasAssistantWork
          ? "during"
          : "before";
    const separator: TurnSeparator = {
      kind: SeparatorKind.Compacted,
      summaryId: added.id,
      summaryMessageId: stored !== null ? messageId : null,
      revision: added.revision,
      turnsCovered: added.turnsCovered,
      tokensBefore: made.tokensBefore ?? null,
      tokensAfter: made.tokensAfter ?? null,
      trigger: added.trigger === SummaryTrigger.Manual ? SummaryTrigger.Manual : SummaryTrigger.Tokens,
      placement,
    };
    appendTurnSeparator(target, separator);
    await scope.uow.turns.save(target);
    if (scope.onSeparator !== undefined && scope.onSeparator !== null) {
      await scope.onSeparator(separator);
    }
  }
  return { summaryId: added.id, summaryRevision: added.revision };
}

/**
 * An AiContextCompacted record in the transcript: the context now shows a stored checkpoint in place of the messages it
 * covers (stage 1), or a deterministic shrink (stage 2). It adds a Compacted separator and no summary row: the checkpoint
 * is already stored. A stage 3 summary still arrives as a summaries.session run (see summary()).
 */
export async function projectCompaction(scope: ProjectionScope, message: AiMessage): Promise<void> {
  const records = aiMessageExtensions(message, AiContextCompactedExtension);
  if (records.length === 0 || !scope.policy.summary || scope.policy.timelineId === null) {
    return;
  }
  const target = await scope.uow.turns.get(scope.turnId);
  if (target === null) {
    return;
  }
  for (const record of records) {
    const separator = await compactedSeparator(scope, record, scope.policy.timelineId, target);
    appendTurnSeparator(target, separator);
    if (scope.onSeparator !== undefined && scope.onSeparator !== null) {
      await scope.onSeparator(separator);
    }
  }
  await scope.uow.turns.save(target);
}

async function compactedSeparator(scope: ProjectionScope, record: AiContextCompacted, timelineId: string, target: SessionTurn): Promise<TurnSeparator> {
  const checkpoint =
    record.activeSummaryId === null
      ? null
      : ((await scope.uow.summaries.revisions(scope.sessionId, timelineId)).find((one) => one.id === record.activeSummaryId) ?? null);
  const covered = record.covers.length > 0 ? (await scope.uow.messages.turnsOf([...record.covers])).length : 0;
  const existing = await scope.uow.messages.ofTurns([target.id]);
  const hasAssistantWork = existing.some((entry) => entry.message.role.value === "assistant");
  return {
    kind: SeparatorKind.Compacted,
    summaryId: checkpoint !== null ? checkpoint.id : null,
    summaryMessageId: null,
    revision: checkpoint !== null ? checkpoint.revision : null,
    turnsCovered: checkpoint !== null && checkpoint.coveredTurnIds.length > 0 ? checkpoint.coveredTurnIds.length : covered,
    tokensBefore: record.tokensBefore,
    tokensAfter: record.tokensAfter,
    trigger: SummaryTrigger.Tokens,
    placement: hasAssistantWork ? "during" : "before",
  };
}

async function turnSummary(
  scope: ProjectionScope,
  made: { readonly text: string; readonly address: string; readonly usage: Spent },
  timelineId: string,
): Promise<ProjectedRefs> {
  const [held] = await scope.uow.summaries.turnSummariesFor([scope.turnId]);
  if (held !== undefined && held.content !== "" && held.throughMessageId === null) {
    return {};
  }
  const content = redactedText(made.text, scope.screen);
  if (content === null) {
    console.warn(`the summary of turn ${scope.turnId} is not kept: the host's screen failed on it`);
    return {};
  }
  const { row: kept, summaryStored } = await scope.uow.summaries.putTurnSummary({
    turnId: scope.turnId,
    timelineId,
    sessionId: scope.sessionId,
    tenant: scope.tenant,
    summary: { content, producedBy: made.address, tokenCount: made.usage.outputTokens, replacedTokenCount: made.usage.inputTokens },
  });
  if (!summaryStored) {
    return {};
  }
  if (scope.embeddingModel !== null) {
    await scope.uow.embeddingJobs.enqueue(
      newEmbeddingJob({ ownerKind: VectorOwnerKind.TurnSummary, ownerId: kept.id, tenant: scope.tenant, model: scope.embeddingModel }),
    );
  }
  return { turnSummaryId: kept.id };
}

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
  const turn = (await scope.uow.messages.ofTurns([scope.turnId])).map((stored) => stored.message);
  for (const statement of givenStatements(turn)) {
    kept.add(normalStatement(statement));
  }
  const fresh = items.filter((item) => !kept.has(normalStatement(item.text)));
  for (const statement of await tombstonedAmong(scope, fresh.map((item) => item.text))) {
    kept.add(statement);
  }
  const added: SessionMemory[] = [];
  for (const item of items) {
    if (kept.has(normalStatement(item.text))) {
      continue;
    }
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
    await scope.uow.memories.setSupersededBy(memory.id, newest.id, null);
  }
  return refs;
}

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

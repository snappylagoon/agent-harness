
import { AiContextCompactedExtension, type AiContextCompacted } from "@agent-harness/agent/Authoring";
import type { CompactBlockToSave } from "@agent-harness/agent";
import { givenStatements } from "@agent-harness/agent/Authoring";
import { REPO_PREFIX, aiMessageExtensions, type AiMessage, mergedTags, modelTags, normalTag, aiMessageText, OPERATIONS, normalStatement } from "@agent-harness/core";
import { AiFactsSchema, AiTitleSchema } from "@agent-harness/core/Authoring";
import type { AiFact, AiTurnSummary } from "@agent-harness/core/Authoring";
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
import { SummaryTrigger, TurnCursorKind, newSessionSummary } from "./records/Summary";
import type { TurnCursor, TurnSummaryWrite } from "./records/Summary";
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
    case OPERATIONS["memory.extract"].id: {
      const made = AiFactsSchema.safeParse(run.result);
      if (!made.success || !policy.memory || policy.timelineId === null) return {};
      const refs = await facts(scope, made.data.items, policy.timelineId, run.finishedAt ?? run.startedAt);
      // A run a person asked for is not the extraction of a turn: it leaves the turn's cursor alone.
      if (run.trigger !== OperationTrigger.Manual && scope.turnId !== "") {
        await putTurn(scope, policy.timelineId, { extraction: { through: { kind: TurnCursorKind.Turn }, memoryIds: refs.memoryIds } });
      }
      return refs;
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

/**
 * The record of a compaction pass in the transcript: it adds the Compacted separator of the turn. The block itself is
 * stored by `recordCompactBlock`, before the record names it. A pass that changed nothing and
 * did not succeed adds no line: a failure has its own line.
 */
export async function projectCompaction(scope: ProjectionScope, message: AiMessage): Promise<SessionTurn["snapshot"]["separators"] | null> {
  const records = aiMessageExtensions(message, AiContextCompactedExtension).filter(
    (record) => (record.outcome !== "short" && record.outcome !== "failed") || record.summaryMessageId !== null || record.shrunkToolUseIds.length > 0,
  );
  if (records.length === 0 || !scope.policy.summary || scope.policy.timelineId === null) {
    return null;
  }
  const target = await scope.uow.turns.get(scope.turnId);
  if (target === null) {
    return null;
  }
  for (const record of records) {
    const separator = await compactedSeparator(scope, record, scope.policy.timelineId, target);
    appendTurnSeparator(target, separator);
    if (scope.onSeparator !== undefined && scope.onSeparator !== null) {
      await scope.onSeparator(separator);
    }
  }
  await scope.uow.turns.save(target);
  return target.snapshot["separators"];
}

async function compactedSeparator(scope: ProjectionScope, record: AiContextCompacted, timelineId: string, target: SessionTurn): Promise<TurnSeparator> {
  const checkpoint =
    record.activeSummaryId === null
      ? null
      : ((await scope.uow.summaries.revisions(scope.sessionId, timelineId)).find((one) => one.id === record.activeSummaryId) ?? null);
  const covered = record.covers.length > 0 ? (await scope.uow.messages.turnsOf([...record.covers])).length : 0;
  const existing = await scope.uow.messages.ofTurns([target.id]);
  const hasAssistantWork = existing.some((entry) => entry.message.role.value === "assistant");
  const manual = scope.summaryTrigger === SummaryTrigger.Manual;
  return {
    kind: SeparatorKind.Compacted,
    summaryId: checkpoint !== null ? checkpoint.id : record.activeSummaryId,
    summaryMessageId: record.summaryMessageId,
    revision: checkpoint !== null ? checkpoint.revision : null,
    turnsCovered: checkpoint !== null && checkpoint.coveredTurnIds.length > 0 ? checkpoint.coveredTurnIds.length : covered,
    tokensBefore: record.tokensBefore,
    tokensAfter: record.tokensAfter,
    trigger: manual ? SummaryTrigger.Manual : SummaryTrigger.Tokens,
    placement: manual ? "after" : hasAssistantWork ? "during" : "before",
    ...(record.failureReason === null ? {} : { failureReason: record.failureReason }),
  };
}

/** Stores a compact block of the timeline. The caller owns the unit. */
export async function recordCompactBlock(scope: ProjectionScope, block: CompactBlockToSave): Promise<string | null> {
  const timelineId = scope.policy.timelineId;
  const through = block.coveredTurnIds.at(-1);
  if (timelineId === null || through === undefined) {
    return null;
  }
  const content = redactedText(block.content, scope.screen);
  if (content === null) {
    console.warn(`the compact block of session ${scope.sessionId} is not kept: the host's screen failed on it`);
    return null;
  }
  const latest = await scope.uow.summaries.latest(scope.sessionId, timelineId);
  const added = newSessionSummary({
    sessionId: scope.sessionId,
    timelineId,
    throughTurnId: through,
    revision: (latest !== null ? latest.revision : 0) + 1,
    trigger: scope.summaryTrigger,
    content,
    producedBy: block.producedBy,
    tokenCount: block.tokenCount,
    replacedTokenCount: block.replacedTokenCount,
    turnsCovered: block.coveredTurnIds.length,
    coveredTurnIds: block.coveredTurnIds,
    throughMessageId: block.throughMessageId,
    skills: block.skills,
  });
  await scope.uow.summaries.add(added);
  return added.id;
}

/**
 * The active memories that came from these turns, and the ones their turn rows name (a fork copies the rows, and
 * they point to the memories of its source). Tombstoned statements are not restored.
 */
export async function memoriesOfTurns(scope: ProjectionScope, turnIds: readonly string[]): Promise<readonly SessionMemory[]> {
  if (!scope.policy.memory || turnIds.length === 0) {
    return [];
  }
  const wanted = new Set(turnIds);
  const own = await scope.uow.memories.active(scope.sessionId);
  const found = own.filter((memory) => memory.sourceTurnId !== null && wanted.has(memory.sourceTurnId));
  const have = new Set(found.map((memory) => String(memory.id)));
  for (const row of await scope.uow.summaries.turnSummariesFor(turnIds)) {
    for (const id of row.memoryIds) {
      const memory = have.has(id) ? null : await scope.uow.memories.get(id);
      if (memory !== null && memory.supersededBy === null) {
        found.push(memory);
        have.add(id);
      }
    }
  }
  const gone = await tombstonedAmong(scope, found.map((memory) => memory.statement));
  return found.filter((memory) => !gone.has(normalStatement(memory.statement)));
}

/** What one `summaries.turn` call made for one turn. The two parts apply independently. */
export type TurnSummaryRecord = {
  readonly turnId: string;
  readonly summary?: NonNullable<TurnSummaryWrite["summary"]>;
  /** `memories` undefined: the call did not ask for them, so the turn is not marked. */
  readonly extraction?: { readonly through: TurnCursor; readonly memories: AiTurnSummary["memories"] };
};

export type TurnSummaryRecorded = { readonly memoryIds: readonly string[]; readonly summaryStored: boolean };

function putTurn(scope: ProjectionScope, timelineId: string, parts: Pick<TurnSummaryWrite, "summary" | "extraction">) {
  return scope.uow.summaries.putTurnSummary({ turnId: scope.turnId, timelineId, sessionId: scope.sessionId, tenant: scope.tenant, ...parts });
}

const sameCursor = (a: TurnCursor | null, b: TurnCursor): boolean =>
  a?.kind === TurnCursorKind.Message && b.kind === TurnCursorKind.Message ? a.messageId === b.messageId : a?.kind === b.kind;

/** True when an earlier `memory.extract` run read this turn: turns from before the cursor existed have no other mark. */
async function extractedByARun(scope: ProjectionScope): Promise<boolean> {
  const runs = await scope.uow.operationRuns.list({ sessionId: scope.sessionId, turnId: scope.turnId, operation: OPERATIONS["memory.extract"].id, limit: 10 });
  return runs.some((run) => run.status === OperationRunStatus.Ok && run.trigger !== OperationTrigger.Manual);
}

/**
 * Stores the result of a turn summary call: the turn row, and the memories the way `memory.extract` keeps them.
 * The caller owns the unit and commits it. Cursors only move forward, and memories are kept only when the extraction
 * cursor moves, so a turn is not extracted twice.
 */
export async function recordTurnSummary(owner: ProjectionScope, record: TurnSummaryRecord, at: Date): Promise<TurnSummaryRecorded> {
  const scope: ProjectionScope = { ...owner, turnId: record.turnId };
  const timelineId = scope.policy.timelineId;
  const turn = await scope.uow.turns.get(record.turnId);
  if (timelineId === null || turn === null || turn.sessionId !== scope.sessionId) {
    throw new Error(`turn ${record.turnId} cannot be recorded in session ${scope.sessionId}`);
  }
  let summary = record.summary;
  if (summary !== undefined) {
    const content = redactedText(summary.content, scope.screen);
    if (content === null) console.warn(`the summary of turn ${scope.turnId} is not kept: the host's screen failed on it`);
    summary = content === null ? undefined : { ...summary, content };
  }
  const memories = scope.policy.memory ? record.extraction?.memories : undefined;
  const through = memories === undefined ? undefined : record.extraction?.through;
  if (summary === undefined && through === undefined) {
    return { memoryIds: [], summaryStored: false };
  }
  // The first write makes and locks the row, so `held` cannot change under this unit.
  const { row: held } = await putTurn(scope, timelineId, {});
  const ran = through !== undefined && held.extracted === null && (await extractedByARun(scope));
  const cursor: TurnCursor | undefined = ran ? { kind: TurnCursorKind.Turn } : through;
  const { row, summaryStored } = await putTurn(scope, timelineId, {
    ...(summary === undefined ? {} : { summary }),
    ...(cursor === undefined ? {} : { extraction: { through: cursor, memoryIds: [] } }),
  });
  if (summaryStored && scope.embeddingModel !== null) {
    await scope.uow.embeddingJobs.enqueue(
      newEmbeddingJob({ ownerKind: VectorOwnerKind.TurnSummary, ownerId: row.id, tenant: scope.tenant, model: scope.embeddingModel }),
    );
  }
  const advanced = through !== undefined && !ran && !sameCursor(held.extracted, through) && sameCursor(row.extracted, through);
  if (!advanced) {
    return { memoryIds: [], summaryStored };
  }
  const { memoryIds } = await facts(scope, memories ?? [], timelineId, at);
  await putTurn(scope, timelineId, { extraction: { through, memoryIds } });
  return { memoryIds, summaryStored };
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

async function facts(scope: ProjectionScope, items: readonly AiFact[], timelineId: string, at: Date): Promise<{ readonly memoryIds: readonly string[] }> {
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

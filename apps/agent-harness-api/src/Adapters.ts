import { AGENT_START, AGENT_START_MAX, AiMessageSchema, assertNever } from "@agent-harness/core";
import { parseJobHandle, WireErrorCode } from "@agent-harness/protocol";
import { COMPACTION_FAILED_SEPARATOR, SUMMARY_FAILED_EXTENSION, claimCompactions } from "@agent-harness/protocol/TranscriptMessages";
import type { CompactionRecord } from "@agent-harness/protocol/TranscriptMessages";

import { hiddenMessageIds, isShownMessage, shownParts } from "@agent-harness/sessions";

import { ApiError } from "./Errors";
import type { AiMessage } from "@agent-harness/core";
import { REQUEST_ATTEMPT, RequestAttemptState, requestAttempt, type QueueLeaseView, type SessionRequest, requestEditedAt, requestOriginOf, requestPromotedAt, TRUSTED_ORIGIN } from "@agent-harness/sessions";
import type { DomainChange, GetTurnTraceOutput, IHost, IHostDescription, IHostReport, ImportSessionMemoriesOutput, McpServerListed, MemorySearched, ReadSessionMemoryOutput } from "@agent-harness/host";

type ReadSessionHistoryResult = Awaited<ReturnType<IHost["readHistory"]>>;


export const pageOf = <T>(items: readonly T[]): { readonly items: readonly T[]; readonly nextCursor: null } => ({ items, nextCursor: null });

export function descriptionView(description: IHostDescription, withSeams: boolean): Record<string, unknown> {
  const { worker: _worker, auth: _auth, seams, ...rest } = description;
  return withSeams ? { ...rest, seams } : rest;
}

export function doctorView(report: IHostReport): Record<string, unknown> {
  return {
    seams: report.seams,
    missing: report.missing,
    embedding: report.embedding,
    storage: { kind: report.storage.kind ?? "none", concurrentUnits: report.storage.concurrentUnits ?? false },
    files: {
      kind: report.files.kind,
      limits: report.files.limits,
      ingest: { extractors: report.files.ingest.extractors, byState: report.files.ingest.byState ?? {}, failures: report.files.ingest.failures },
      collectorEverySeconds: report.files.collectorEverySeconds,
    },
    models: { count: report.models.count, unpriced: report.models.unpriced.length },
    prompts: report.prompts.map((prompt) => ({ id: prompt.id, source: prompt.source, origin: prompt.origin, settingIn: prompt.settingIn.length === 0 ? null : prompt.settingIn.join(", ") })),
    warnings: report.warnings,
  };
}

export function memoryHitsView(found: MemorySearched): Record<string, unknown> {
  return {
    hits: found.hits.map((hit) => ({ ...hit, sources: [hit.memory.sessionId] })),
    semantic: found.semantic,
  };
}

export function fileUnitsView(read: ReadSessionHistoryResult): Record<string, unknown> {
  const { turns: _turns, ...rest } = read;
  return { ...rest, units: read.units ?? [] };
}

export const dateOf = (value: unknown): Date | undefined => (typeof value === "string" ? new Date(value) : undefined);

export function messageOf(message: unknown): string | AiMessage {
  if (typeof message === "string") {
    return message;
  }
  return AiMessageSchema.parse({ ...(message as object), caller: null });
}

export function activeView(out: { readonly byState: ReadonlyMap<string, number>; readonly total: number }): Record<string, unknown> {
  return { byState: Object.fromEntries(out.byState), total: out.total };
}

export function traceSpansView(out: GetTurnTraceOutput): Record<string, unknown> {
  return {
    turnId: out.turnId,
    spans: out.spans.map(({ span, complete }) => {
      const { blobRef: _blobRef, ...rest } = span as typeof span & { blobRef: string };
      return { ...rest, complete };
    }),
  };
}

export function clusterView(read: ReadSessionMemoryOutput): Record<string, unknown> {
  return {
    fact: read.fact,
    cluster: read.cluster === null ? null : { id: read.cluster.id, members: read.cluster.members, sessions: [...new Set(read.cluster.members.map((member) => member.sessionId))] },
    history: read.history,
  };
}

export function importedView(out: ImportSessionMemoriesOutput): Record<string, unknown> {
  return { items: out.items.map(([externalKey, memory, created]) => ({ externalKey, memory, created })) };
}

export function pendingView(record: Extract<DomainChange, { kind: "approval" }>["approval"]): Record<string, unknown> {
  return {
    id: record.id,
    askId: record.askId,
    rootSessionId: record.rootSessionId,
    raisedSessionId: record.raisedSessionId,
    raisedTurnId: record.raisedTurnId,
    path: record.path,
    tool: record.tool,
    input: record.toolInput,
    title: record.title,
    description: record.description,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
  };
}

type TranscriptTurnOf = Awaited<ReturnType<IHost["getTurn"]>>;

type ToolResultPart = { readonly kind: string; readonly toolUseId?: unknown; readonly output?: unknown; readonly isError?: unknown };

/**
 * A stored tool call carries its result, and the tool message carries the same result again, so a long turn sent both
 * (half of its bytes). With `lean`, a call whose result its tool message repeats exactly sends no copy: the reader takes
 * it from the message. A call whose result differs, or that has an error, keeps its own.
 */
function withoutRepeatedResults(turn: TranscriptTurnOf, messages: readonly { readonly message: { readonly content: readonly ToolResultPart[] } }[]): TranscriptTurnOf["toolCalls"] {
  const held = new Map<string, ToolResultPart>();
  for (const entry of messages) for (const part of entry.message.content) if (part.kind === "tool_result" && typeof part.toolUseId === "string") held.set(part.toolUseId, part);
  return turn.toolCalls.map((stored) => {
    const result = stored.call.result as { readonly output?: unknown; readonly isError?: unknown } | null | undefined;
    const error = stored.call.error as Readonly<Record<string, unknown>> | null | undefined;
    const message = held.get(stored.toolUseId);
    const same = result != null && message !== undefined && (error == null || Object.keys(error).length === 0) && result.output === message.output && (result.isError === true) === (message.isError === true);
    return same ? { ...stored, call: { ...stored.call, result: null } } : stored;
  });
}

/** A lean read sends no more than this much of a tool result; the rest comes from `turns.get`. */
export const LEAN_OUTPUT_CHARS = 1024;

function clipped<T extends { readonly kind: string }>(part: T, starts: ReadonlySet<string>): T {
  const result = part as ToolResultPart;
  if (result.kind !== "tool_result" || typeof result.output !== "string" || result.output.length <= LEAN_OUTPUT_CHARS) return part;
  const cut = result.output.charCodeAt(LEAN_OUTPUT_CHARS - 1) >= 0xd800 && result.output.charCodeAt(LEAN_OUTPUT_CHARS - 1) <= 0xdbff ? LEAN_OUTPUT_CHARS - 1 : LEAN_OUTPUT_CHARS;
  // Match before clipping. Failure lines occupy their original slots in a batch.
  const launches = typeof result.toolUseId === "string" && starts.has(result.toolUseId)
    ? result.output.split("\n", AGENT_START_MAX).flatMap((line, index) => {
        const handle = parseJobHandle(line);
        return handle === null ? [] : [{ index, jobId: handle.job_id, sessionId: handle.session_id, tool: handle.tool }];
      })
    : [];
  return { ...part, output: result.output.slice(0, cut), outputBytes: Buffer.byteLength(result.output), ...(launches.length ? { launches } : {}) };
}

type SeparatorOf = TranscriptTurnOf["separators"][number];

/**
 * The reader draws a compaction line just before the message its separator names (`summaryMessageId`). The summary message
 * is hidden from the wire, and a stage 1 or 2 compaction, or a summarising one that kept no id, names nothing, so the line
 * would fall to the end of the turn and the work before it would be one long section. Here each compaction is pointed at the
 * first message that is sent after the point where it happened: where its summary message was, or where its step record sits.
 * A compaction after the last message stays unplaced.
 */
function anchoredSeparators(turn: TranscriptTurnOf, visible: readonly { readonly id: string; readonly sequence: number }[]): TranscriptTurnOf["separators"] {
  const nextAfter = (sequence: number): string | null => visible.find((entry) => entry.sequence > sequence)?.id ?? null;
  const bySequence = new Map(turn.messages.map((entry) => [entry.id, entry.sequence] as const));
  const compacted = turn.separators.filter((separator): separator is SeparatorOf & { readonly kind: "compacted" } => separator.kind === "compacted" && separator.placement !== "after");
  const records: CompactionRecord<object>[] = [];
  const at = new Map<object, number>();
  for (const entry of [...turn.messages].sort((a, b) => a.sequence - b.sequence)) {
    if (entry.message.role.sent) continue;
    for (const part of entry.message.content) {
      if (part.kind !== "extension") continue;
      const ext = part as unknown as Readonly<Record<string, unknown>>;
      records.push({ key: part, type: String(ext["type"] ?? ""), tokensBefore: ext["tokensBefore"], tokensAfter: ext["tokensAfter"], summaryMessageId: typeof ext["summaryMessageId"] === "string" ? ext["summaryMessageId"] : "" });
      at.set(part, entry.sequence);
    }
  }
  const named = new Set(compacted.flatMap((separator) => (separator.summaryMessageId == null ? [] : [separator.summaryMessageId])));
  const claimed = claimCompactions(records, compacted.filter((separator) => separator.summaryMessageId == null), (id) => named.has(id));
  const anchorOf = new Map<SeparatorOf, string | null>();
  for (const [part, separator] of claimed) anchorOf.set(separator, nextAfter(at.get(part)!));
  for (const separator of compacted) {
    const named = separator.summaryMessageId;
    const sequence = named == null ? undefined : bySequence.get(named);
    if (sequence !== undefined && !visible.some((entry) => entry.id === named)) anchorOf.set(separator, nextAfter(sequence));
  }
  const failed = records.flatMap((one) => {
    if (one.type !== SUMMARY_FAILED_EXTENSION) return [];
    const ext = one.key as unknown as Readonly<Record<string, unknown>>;
    return [{ kind: COMPACTION_FAILED_SEPARATOR, code: String(ext["code"] ?? ""), message: String(ext["message"] ?? ""), beforeMessageId: nextAfter(at.get(one.key)!) } as unknown as SeparatorOf];
  });
  return [...turn.separators.map((separator) => (anchorOf.has(separator) ? ({ ...separator, summaryMessageId: anchorOf.get(separator) ?? null } as SeparatorOf) : separator)), ...failed];
}

export function transcriptTurnView(turn: TranscriptTurnOf, options: { readonly lean?: boolean } = {}): TranscriptTurnOf {
  const { window, ...whole } = turn;
  const hidden = hiddenMessageIds(turn.messages, turn.toolCalls);
  const shown = turn.messages.filter((entry) => isShownMessage(entry, hidden)).map((entry) => ({ ...entry, message: { ...entry.message, content: shownParts(entry) } }));
  // Separators are placed against every shown message the read holds, then the page is cut: a place outside it stays right.
  const anchored = anchoredSeparators(turn, shown);
  const page = window === undefined ? null : new Set(window.messageIds);
  const messages = page === null ? shown : shown.filter((entry) => page.has(entry.id));
  const separators = window === undefined ? anchored : withSequences(anchored, shown);
  const used = new Set(messages.flatMap((entry) => entry.message.content.flatMap((part) => (part.kind === "tool_use" || part.kind === "tool_result" ? [part.toolUseId] : []))));
  const toolCalls = window === undefined ? turn.toolCalls : turn.toolCalls.filter((stored) => used.has(stored.toolUseId));
  const view = { ...whole, ...(window === undefined ? {} : { olderBeforeSequence: window.olderBeforeSequence }), messages: messages as never, toolCalls, separators };
  if (options.lean !== true) return view;
  const starts = new Set(toolCalls.filter(stored => stored.call.name === AGENT_START).map(stored => stored.toolUseId));
  return {
    ...view,
    messages: messages.map((entry) => ({ ...entry, message: { ...entry.message, content: entry.message.content.map(part => clipped(part, starts)) } })) as never,
    // Against every message held: a result on a newer page is not repeated on the page that holds its call.
    toolCalls: withoutRepeatedResults(view, shown as never),
  };
}

/** A part of a turn cannot place a line whose message it does not hold, so each placed one also names that message's sequence. */
function withSequences(separators: TranscriptTurnOf["separators"], shown: readonly { readonly id: string; readonly sequence: number }[]): TranscriptTurnOf["separators"] {
  const sequenceOf = new Map(shown.map((entry) => [entry.id, entry.sequence] as const));
  return separators.map((separator) => {
    const line = separator as unknown as { readonly summaryMessageId?: string | null; readonly beforeMessageId?: string | null };
    const id = line.summaryMessageId ?? line.beforeMessageId;
    const sequence = id == null ? undefined : sequenceOf.get(id);
    return sequence === undefined ? separator : ({ ...separator, beforeSequence: sequence } as unknown as SeparatorOf);
  });
}

type SessionTraceOf = Awaited<ReturnType<IHost["buildSessionTrace"]>>;

export function sessionTraceView(trace: SessionTraceOf): Record<string, unknown> {
  return { ...trace, nodes: trace.nodes.map((node) => ({ ...node, turnId: node.turnId ?? null, endedAt: node.endedAt ?? null, durationMs: node.durationMs ?? null })) };
}

export function turnCallsView(out: Awaited<ReturnType<IHost["turnCalls"]>>): Record<string, unknown> {
  return {
    turnId: out.turnId,
    totalCostUsd: out.totalCostUsd,
    unpricedCalls: out.unpricedCalls,
    breakdown: out.breakdown,
    items: out.items.map(({ usage, context, operation, source }) => ({
      category: source.category,
      part: source.part,
      aspect: operation?.aspect ?? null,
      operation: operation?.operation ?? null,
      runId: operation?.runId ?? null,
      attempt: operation?.attempt ?? null,
      messageId: usage.messageId,
      purpose: usage.purpose,
      step: usage.step,
      model: usage.model,
      provider: usage.provider,
      node: usage.node,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      costUsd: usage.costUsd,
      priced: usage.priced,
      at: usage.at,
      context:
        context === null
          ? null
          : {
              reported: context.reported,
              requestTokens: context.inputTokens,
              estimatedTokens: context.estimatedTokens,
              inputCostUsd: context.inputCostUsd,
              outputCostUsd: context.outputCostUsd,
              components: context.components,
            },
    })),
  };
}

export function contextView(out: Awaited<ReturnType<IHost["measureContext"]>>): Record<string, unknown> {
  return { ...out, byKind: Object.fromEntries(Object.entries(out.byKind).map(([kind, tokens]) => [kind, { tokens }])) };
}

export function commandRunView(out: Awaited<ReturnType<IHost["runCommand"]>>): Record<string, unknown> {
  switch (out.kind) {
    case "action":
    case "client":
      return { ...out };
    default:
      return assertNever(out, "command run");
  }
}

function queueDeliveryView(request: SessionRequest): Record<string, unknown> | null {
  let attempt;
  try {
    attempt = requestAttempt(request);
  } catch {
    return { state: "invalid", attemptId: null, cause: null };
  }
  switch (attempt.state) {
    case RequestAttemptState.None:
    case RequestAttemptState.Applied:
    case RequestAttemptState.Resolved:
      return null;
    case RequestAttemptState.Reserved:
    case RequestAttemptState.Awaiting:
    case RequestAttemptState.Accepted:
      return { state: attempt.state, attemptId: attempt.attemptId, cause: null };
    case RequestAttemptState.Uncertain:
      return { state: attempt.state, attemptId: attempt.attemptId, cause: attempt.cause };
    default:
      return assertNever(attempt, "request attempt");
  }
}

function queueOptionsView(options: Record<string, unknown>): Record<string, unknown> {
  const { [REQUEST_ATTEMPT]: _attempt, delivery_resolution: _resolution, [TRUSTED_ORIGIN]: _origin, ...rest } = options;
  return rest;
}

function queueOriginView(request: SessionRequest): Record<string, unknown> | null {
  const origin = requestOriginOf(request.options);
  if (origin === null) {
    return null;
  }
  return { kind: origin.kind, outcome: origin.outcome, jobId: origin.jobId ?? null, sessionId: origin.sessionId ?? null, tool: origin.tool ?? null };
}

export function queueItemView(request: SessionRequest, lease: QueueLeaseView | null, callerId: string): Record<string, unknown> {
  const mine = lease !== null && lease.requestId === request.id ? lease : null;
  return {
    ...request,
    options: queueOptionsView(request.options),
    position: request.seq,
    editedAt: requestEditedAt(request),
    promotedAt: requestPromotedAt(request),
    lease: mine === null ? null : { holder: mine.holder, holderIsMe: mine.holder === callerId, expiresAt: mine.expiresAt },
    delivery: queueDeliveryView(request),
    origin: queueOriginView(request),
  };
}

export function mcpServerWire(view: McpServerListed): Record<string, unknown> {
  return { ...view, error: "error" in view ? view.error : null, connectedAt: "connectedAt" in view ? view.connectedAt : null };
}

export async function bodyBytes(body: ReadableStream<Uint8Array> | Uint8Array | undefined, limit: number): Promise<Uint8Array> {
  if (body === undefined) {
    return new Uint8Array();
  }
  if (body instanceof Uint8Array) {
    return body;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new ApiError(WireErrorCode.PayloadTooLarge, `the body is longer than ${limit} bytes`, { limit });
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

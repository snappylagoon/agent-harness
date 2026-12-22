import { AiMessageSchema, assertNever } from "@agent-harness/core";
import { WireErrorCode } from "@agent-harness/protocol";
import { COMPACTION_FAILED_SEPARATOR, REPAIR_REQUESTED_EXTENSION, SUMMARIZED_EXTENSION, SUMMARY_FAILED_EXTENSION, claimCompactions } from "@agent-harness/protocol/TranscriptMessages";
import type { CompactionRecord } from "@agent-harness/protocol/TranscriptMessages";

import { ApiError } from "./Errors";
import type { AiMessage } from "@agent-harness/core";
import { type QueueLeaseView, type SessionRequest, requestEditedAt, requestPromotedAt } from "@agent-harness/sessions";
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

function clipped<T extends { readonly kind: string }>(part: T): T {
  const result = part as unknown as { readonly kind: string; readonly output?: unknown };
  if (result.kind !== "tool_result" || typeof result.output !== "string" || result.output.length <= LEAN_OUTPUT_CHARS) return part;
  const cut = result.output.charCodeAt(LEAN_OUTPUT_CHARS - 1) >= 0xd800 && result.output.charCodeAt(LEAN_OUTPUT_CHARS - 1) <= 0xdbff ? LEAN_OUTPUT_CHARS - 1 : LEAN_OUTPUT_CHARS;
  return { ...part, output: result.output.slice(0, cut), outputBytes: Buffer.byteLength(result.output) };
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
  const shown = new Set(["text", "reasoning", "tool_use", "tool_result", "file"]);
  const nonRetryableCalls = new Set(
    turn.toolCalls
      .filter((stored) => (stored.call.error as { retryable?: unknown } | null | undefined)?.retryable === false)
      .map((stored) => stored.toolUseId),
  );
  const hidden = new Set<string>();
  for (const entry of turn.messages) {
    if (entry.message.role.sent) continue;
    for (const part of entry.message.content) {
      if (part.kind !== "extension") continue;
      const ext = part as Readonly<Record<string, unknown>>;
      if (ext["type"] === SUMMARIZED_EXTENSION && typeof ext["summaryMessageId"] === "string") {
        hidden.add(ext["summaryMessageId"]);
      } else if (
        ext["type"] === REPAIR_REQUESTED_EXTENSION &&
        typeof ext["messageId"] === "string" &&
        Array.isArray(ext["toolUseIds"]) &&
        ext["toolUseIds"].some((id) => typeof id === "string" && nonRetryableCalls.has(id))
      ) {
        hidden.add(ext["messageId"]);
      }
    }
  }
  const messages = turn.messages
    .filter((entry) => entry.message.role.sent && !hidden.has(entry.id) && (entry.message.id === null || !hidden.has(entry.message.id)))
    .map((entry) => ({ ...entry, message: { ...entry.message, content: entry.message.content.filter((part) => shown.has(part.kind)) } }))
    .filter((entry) => entry.message.content.length > 0);
  const separators = anchoredSeparators(turn, messages);
  if (options.lean !== true) return { ...turn, messages: messages as never, separators };
  return {
    ...turn,
    separators,
    messages: messages.map((entry) => ({ ...entry, message: { ...entry.message, content: entry.message.content.map(clipped) } })) as never,
    toolCalls: withoutRepeatedResults(turn, messages as never),
  };
}

type SessionTraceOf = Awaited<ReturnType<IHost["buildSessionTrace"]>>;

export function sessionTraceView(trace: SessionTraceOf): Record<string, unknown> {
  return { ...trace, nodes: trace.nodes.map((node) => ({ ...node, turnId: node.turnId ?? null, endedAt: node.endedAt ?? null, durationMs: node.durationMs ?? null })) };
}

export function turnCallsView(out: Awaited<ReturnType<IHost["turnCalls"]>>): Record<string, unknown> {
  return {
    turnId: out.turnId,
    items: out.items.map(({ usage, context, operation }) => ({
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
    case "prompt":
      return { kind: out.kind, command: out.command, text: out.text, ...out.sent };
    case "action":
    case "client":
      return { ...out };
    default:
      return assertNever(out, "command run");
  }
}

export function queueItemView(request: SessionRequest, lease: QueueLeaseView | null, callerId: string): Record<string, unknown> {
  const mine = lease !== null && lease.requestId === request.id ? lease : null;
  return {
    ...request,
    position: request.seq,
    editedAt: requestEditedAt(request),
    promotedAt: requestPromotedAt(request),
    lease: mine === null ? null : { holder: mine.holder, holderIsMe: mine.holder === callerId, expiresAt: mine.expiresAt },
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

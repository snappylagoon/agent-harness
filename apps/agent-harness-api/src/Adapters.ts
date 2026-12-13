import { AiMessageSchema, assertNever } from "@agent-harness/core";
import { WireErrorCode } from "@agent-harness/protocol";

import { ApiError } from "./Errors";
import type { AiMessage } from "@agent-harness/core";
import { type QueueLeaseView, type SessionRequest, requestEditedAt, requestPromotedAt } from "@agent-harness/sessions";
import type { DomainChange, GetTurnTraceOutput, IHost, IHostDescription, IHostReport, ImportSessionMemoriesOutput, McpServerListed, MemorySearched, ReadSessionMemoryOutput } from "@agent-harness/host";

type ReadSessionHistoryResult = Awaited<ReturnType<IHost["readHistory"]>>;

// Where a host record and a wire view differ in more than spelling and dates, the difference is written here, once: the dispatcher then
// spells the keys (camelCase to snake_case) and checks the result against the catalogue's schema.

/** A list that is not paged: `{ items, next_cursor: null }`. */
export const pageOf = <T>(items: readonly T[]): { readonly items: readonly T[]; readonly nextCursor: null } => ({ items, nextCursor: null });

/** `IHostDescription` without the worker; the seams only for a caller who holds the `config:admin` scope. */
export function descriptionView(description: IHostDescription, withSeams: boolean): Record<string, unknown> {
  const { worker: _worker, auth: _auth, seams, ...rest } = description;
  return withSeams ? { ...rest, seams } : rest;
}

/** `IHostReport` as the wire's `HostReport`: counts where the report lists, no secrets or auth facts (they are not in the view). */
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

/** A memory hit names the sessions that hold the fact: the host counts them, so the one session it was found in stands for them. */
export function memoryHitsView(found: MemorySearched): Record<string, unknown> {
  return {
    hits: found.hits.map((hit) => ({ ...hit, sources: [hit.memory.sessionId] })),
    semantic: found.semantic,
  };
}

/** `files.units.read`: the units of one file, which is what a `file_units` history read answers besides its (empty) turns. */
export function fileUnitsView(read: ReadSessionHistoryResult): Record<string, unknown> {
  const { turns: _turns, ...rest } = read;
  return { ...rest, units: read.units ?? [] };
}

/** An ISO string from the wire as a `Date` (the services take dates); undefined stays undefined. */
export const dateOf = (value: unknown): Date | undefined => (typeof value === "string" ? new Date(value) : undefined);

/** A message of the wire: a string stays one; an object becomes the core's `AiMessage` (the role is the `AiRole` class there). A client never sets `caller`: the service does. */
export function messageOf(message: unknown): string | AiMessage {
  if (typeof message === "string") {
    return message;
  }
  return AiMessageSchema.parse({ ...(message as object), caller: null });
}

/** `usage.active`: the counts by state as a plain record. */
export function activeView(out: { readonly byState: ReadonlyMap<string, number>; readonly total: number }): Record<string, unknown> {
  return { byState: Object.fromEntries(out.byState), total: out.total };
}

/** `traces.turn.get`: the spans without the store paths (`blobRef`) and part keys. */
export function traceSpansView(out: GetTurnTraceOutput): Record<string, unknown> {
  return {
    turnId: out.turnId,
    spans: out.spans.map(({ span, complete }) => {
      const { blobRef: _blobRef, ...rest } = span as typeof span & { blobRef: string };
      return { ...rest, complete };
    }),
  };
}

/** `memory.facts.history`: the cluster of a fact lists session ids, where the service counts them. */
export function clusterView(read: ReadSessionMemoryOutput): Record<string, unknown> {
  return {
    fact: read.fact,
    cluster: read.cluster === null ? null : { id: read.cluster.id, members: read.cluster.members, sessions: [...new Set(read.cluster.members.map((member) => member.sessionId))] },
    history: read.history,
  };
}

/** `memory.facts.import`: the service answers `[external_key, fact, created]` triples; the wire has objects. */
export function importedView(out: ImportSessionMemoriesOutput): Record<string, unknown> {
  return { items: out.items.map(([externalKey, memory, created]) => ({ externalKey, memory, created })) };
}

/** A stored approval ask as the wire's `PendingApproval` (what `approvals.list` shows). */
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

/** What a client reads of a turn: the messages a model was sent (the layers above core keep `step` marks between them), and of each only the parts the wire shows. */
export function transcriptTurnView(turn: TranscriptTurnOf): TranscriptTurnOf {
  const shown = new Set(["text", "reasoning", "tool_use", "tool_result", "file"]);
  return {
    ...turn,
    messages: turn.messages
      .filter((entry) => entry.message.role.sent)
      .map((entry) => ({ ...entry, message: { ...entry.message, content: entry.message.content.filter((part) => shown.has(part.kind)) } }))
      .filter((entry) => entry.message.content.length > 0) as never,
  };
}

type SessionTraceOf = Awaited<ReturnType<IHost["buildSessionTrace"]>>;

/** `traces.session.build`: a node's `turnId`, `endedAt` and `durationMs` are absent in the builder's and `null` on the wire. */
export function sessionTraceView(trace: SessionTraceOf): Record<string, unknown> {
  return { ...trace, nodes: trace.nodes.map((node) => ({ ...node, turnId: node.turnId ?? null, endedAt: node.endedAt ?? null, durationMs: node.durationMs ?? null })) };
}

/** `turns.calls`: a call is its usage row with the composition of its request beside it (null when none was recorded). */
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

/** `sessions.context.measure`: each kind of the estimate is `{ tokens }` on the wire, so a kind can later say more than a count. */
export function contextView(out: Awaited<ReturnType<IHost["measureContext"]>>): Record<string, unknown> {
  return { ...out, byKind: Object.fromEntries(Object.entries(out.byKind).map(([kind, tokens]) => [kind, { tokens }])) };
}

/** What `commands.run` did, as the wire's union by `kind`: a prompt command carries the result of the send it made (as `turns.start` answers it). */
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

/**
 * A request of the queue as `QueueItem` shows it: the request, its place (`seq`), when its text was edited or it was promoted, and
 * its live edit lease (`holderIsMe`: the same caller; the lease id is never shown).
 */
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

/** An MCP server as the wire has it (`McpServerView` of the protocol): the reason and the time are always there, null when the state has none. */
export function mcpServerWire(view: McpServerListed): Record<string, unknown> {
  return { ...view, error: "error" in view ? view.error : null, connectedAt: "connectedAt" in view ? view.connectedAt : null };
}

/** The whole of a raw request body as bytes, refusing one longer than `limit` (a body sent in chunks has no length to check beforehand). */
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

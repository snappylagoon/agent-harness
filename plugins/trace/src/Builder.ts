import type { IProvenanceRecord } from "@agent-harness/plugin-sdk";

import { type AiCaller, OPERATIONS, cacheHitRate, aiMessageExtensions, sumUsd } from "@agent-harness/plugin-sdk";
import { SessionEventKind, describeSeparator, type SessionMessageContext, type SessionMessageUsage, type TurnSeparator, type Session, type SessionTurn } from "@agent-harness/plugin-sdk";
import { streamTurnTrace, loadSession, type SessionEnv } from "@agent-harness/plugin-sdk";
import { AiAgentEventKind, AiContextCompactedExtension, AiMemoryRecalledExtension } from "@agent-harness/plugin-sdk";

export const TraceKind = {
  Session: "session",
  Turn: "turn",
  ModelRequest: "model_request",
  ModelResponse: "model_response",
  ModelRetry: "model_retry",
  ModelFailure: "model_failure",
  CacheMiss: "cache_miss",
  ToolCall: "tool_call",
  ToolResult: "tool_result",
  ToolRepair: "tool_repair",
  Approval: "approval",
  EscalatedApproval: "escalated_approval",
  Ask: "ask",
  Permission: "permission",
  Hook: "hook",
  GraphRoute: "graph_route",
  BudgetCheck: "budget_check",
  Suspension: "suspension",
  Control: "control",
  Job: "job",
  Operation: "operation",
  OperationAttempt: "operation_attempt",
  Summary: "summary",
  MemoryRecalled: "memory_recalled",
  MemoryExtracted: "memory_extracted",
  Separator: "separator",
  Skill: "skill",
} as const;
export type TraceKind = (typeof TraceKind)[keyof typeof TraceKind];

const TRACE_KIND_OF_OPERATION: Readonly<Record<string, TraceKind>> = {
  [OPERATIONS["summaries.session"].id]: TraceKind.Summary,
  [OPERATIONS["compaction.context"].id]: TraceKind.Summary,
  [OPERATIONS["memory.recall"].id]: TraceKind.MemoryRecalled,
  [OPERATIONS["memory.extract"].id]: TraceKind.MemoryExtracted,
};

export interface ITraceProvenance {
  readonly kind: string;
  readonly registry: string;
  readonly id: string;
  readonly plugin: string | null;
  readonly bundle?: string;
  readonly version?: string;
  readonly swaps?: number;
  readonly boot?: string;
}

export interface ITraceNode {
  readonly id: string;
  readonly kind: TraceKind;
  readonly parentId: string | null;
  readonly sessionId: string;
  readonly turnId?: string;
  readonly at: string;
  readonly endedAt?: string;
  readonly durationMs?: number;
  readonly title: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly provenance: readonly ITraceProvenance[];
}

export interface ISessionTrace {
  readonly sessionId: string;
  readonly nodes: readonly ITraceNode[];
  readonly sessions: readonly { readonly id: string; readonly parentSessionId: string | null; readonly agentRef: string; readonly sessionType: string }[];
  readonly problems: readonly string[];
}

export interface ITraceSource {
  readonly env: SessionEnv;
  readonly caller: AiCaller;
  provenanceOf(turnId: string): readonly IProvenanceRecord[] | Promise<readonly IProvenanceRecord[]>;
}

type Json = Record<string, any>;

const iso = (value: Date | string | null | undefined): string => (value === null || value === undefined ? "" : new Date(value).toISOString());

const span = (from: string, to: string): number => Math.max(0, new Date(to).getTime() - new Date(from).getTime());

function provenanceFor(records: readonly IProvenanceRecord[], ref: string, kinds?: readonly string[]): ITraceProvenance[] {
  return records
    .filter((record) => record.ref === ref && (kinds === undefined || kinds.includes(record.kind)))
    .map((record) => ({
      kind: record.kind,
      registry: record.registry,
      id: record.id,
      plugin: record.plugin,
      ...(record.bundle === undefined ? {} : { bundle: record.bundle }),
      ...(record.version === undefined ? {} : { version: record.version }),
      ...(record.swaps === undefined ? {} : { swaps: record.swaps }),
      boot: record.boot,
    }));
}

function textOf(value: unknown, max = 200): string {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

class Collector {
  readonly nodes: ITraceNode[] = [];

  readonly ids = new Set<string>();

  readonly sessions: ISessionTrace["sessions"][number][] = [];

  add(node: ITraceNode): void {
    if (this.ids.has(node.id)) {
      throw new Error(`the trace names ${node.id} twice`);
    }
    this.ids.add(node.id);
    this.nodes.push(node);
  }
}

async function addTurn(source: ITraceSource, out: Collector, session: Session, turn: SessionTurn, parentId: string): Promise<void> {
  const records = await source.provenanceOf(turn.id);
  const turnNode = `turn:${turn.id}`;
  const requests: { id: string; step: number; at: string }[] = [];
  const started = new Map<string, string>();
  const responseOfMessage = new Map<string, string>();
  let lastResponse: string | null = null;
  let usageIn = 0;
  let usageOut = 0;
  const steps: ITraceNode[] = [];
  const base = { sessionId: session.id, turnId: turn.id };
  const callNode = (call: Json, at: string, provenance: ITraceProvenance[]): ITraceNode => ({
    ...base,
    id: `tool_call:${turn.id}:${call["callId"]}`,
    kind: TraceKind.ToolCall,
    parentId: responseOfMessage.get(String(call["sourceMessageId"])) ?? `model_response:message:${call["sourceMessageId"]}`,
    at,
    title: `tool call ${call["name"]} ${textOf(call["input"], 80)}`,
    data: { tool: call["name"], input: call["input"], callId: call["callId"], toolUseId: call["toolUseId"], sourceMessageId: call["sourceMessageId"] },
    provenance,
  });

  const stored = (await source.env.uow.messages.ofTurns([turn.id])).map((row) => row.message);
  const recalledOf = stored.flatMap((message) => aiMessageExtensions(message, AiMemoryRecalledExtension));
  const written = (await source.env.uow.memories.ofSession(session.id)).filter((fact) => fact.sourceTurnId === turn.id);
  const usageRows = await source.env.uow.usage.callsOfTurns([turn.id]);
  const contextRows = await source.env.uow.usage.contextsOfTurns([turn.id]);
  const usageByMessage = new Map<string, SessionMessageUsage>(usageRows.map((row) => [row.messageId, row]));
  const usageByStep = new Map<string, SessionMessageUsage>(usageRows.map((row) => [`${row.purpose}:${row.step}`, row]));
  const contextByMessage = new Map<string, SessionMessageContext>(contextRows.map((row) => [row.messageId, row]));
  const hooks = new Map<string, { index: number; at: string }>();
  const asks = new Map<string, { index: number; at: string }>();
  const permissions = new Map<string, { index: number; at: string }>();
  const suspensions: { index: number; at: string; step: number }[] = [];

  let harness: ITraceProvenance[] = [];
  for await (const line of streamTurnTrace(source.env, { caller: source.caller, sessionId: session.id, turnId: turn.id, includeDeltas: false })) {
    const e = line.e as Json;
    const kind = String(e["kind"]);
    const at = iso(e["at"]);
    const ref = String(e["id"]);
    if (kind === AiAgentEventKind.RequestReceived) {
      harness = provenanceFor(records, ref, ["harness"]);
    } else if (kind === AiAgentEventKind.ModelRequested) {
      const id = `model_request:${ref}`;
      requests.push({ id, step: Number(e["step"]), at });
      steps.push({
        ...base,
        id,
        kind: TraceKind.ModelRequest,
        parentId: turnNode,
        at,
        title: `model request #${e["step"]} to ${e["address"]}`,
        data: {
          step: e["step"],
          purpose: e["purpose"],
          node: e["node"] ?? null,
          address: e["address"],
          providerId: e["providerId"] ?? null,
          wireId: e["wireId"] ?? null,
          messages: (e["context"]?.messages ?? []).length,
          tools: (e["context"]?.tools ?? []).map((tool: Json) => tool["name"]),
          composition: e["composition"] ?? null,
        },
        provenance: provenanceFor(records, ref, ["model", "provider"]),
      });
    } else if (kind === AiAgentEventKind.ModelGenerated) {
      const request = [...requests].reverse().find((one) => one.step === Number(e["step"]));
      const usage = e["generation"]?.usage ?? {};
      usageIn += Number(usage.inputTokens ?? 0);
      usageOut += Number(usage.outputTokens ?? 0);
      const content = (e["generation"]?.message?.content ?? []) as Json[];
      const asked = content.filter((part) => part["kind"] === "tool_use").map((part) => part["name"]);
      const text = content.filter((part) => part["kind"] === "text").map((part) => String(part["text"] ?? "")).join("");
      const reasoning = content.filter((part) => part["kind"] === "reasoning" || part["kind"] === "thinking").map((part) => String(part["text"] ?? "")).join("");
      const generationMessageId = e["generation"]?.message?.id ?? null;
      const recorded = (generationMessageId === null ? undefined : usageByMessage.get(String(generationMessageId))) ?? usageByStep.get(`${String(e["purpose"] ?? "turn")}:${Number(e["step"])}`);
      const context = recorded === undefined ? undefined : contextByMessage.get(recorded.messageId);
      lastResponse = `model_response:${ref}`;
      if (generationMessageId !== null && generationMessageId !== undefined) {
        responseOfMessage.set(String(generationMessageId), lastResponse);
      }
      steps.push({
        ...base,
        id: lastResponse,
        kind: TraceKind.ModelResponse,
        parentId: request?.id ?? turnNode,
        at,
        ...(request === undefined ? {} : { endedAt: at, durationMs: span(request.at, at) }),
        title: `model response: ${asked.length > 0 ? `asks for ${asked.join(", ")}` : "final answer"}`,
        data: {
          step: e["step"],
          purpose: e["purpose"],
          node: e["node"] ?? null,
          stopReason: e["generation"]?.stopReason,
          usage: cacheUsage(usage),
          costUsd: recorded?.costUsd ?? null,
          provider: recorded?.provider ?? null,
          model: recorded?.model ?? null,
          promptDigest: context?.promptDigest ?? null,
          firstTokenMs: e["firstTokenMs"] ?? null,
          slotWaitMs: e["slotWaitMs"] ?? null,
          requestedTools: asked,
          address: e["address"],
          ...(text === "" ? {} : { text }),
          ...(reasoning === "" ? {} : { reasoning }),
          ...(generationMessageId === null ? {} : { messageId: generationMessageId }),
        },
        provenance: [],
      });
    } else if (kind === AiAgentEventKind.ModelRetrying) {
      const request = [...requests].reverse().find((one) => one.step === Number(e["step"]));
      steps.push({
        ...base,
        id: `model_retry:${ref}`,
        kind: TraceKind.ModelRetry,
        parentId: request?.id ?? turnNode,
        at,
        durationMs: Math.max(0, Math.round(Number(e["delayS"] ?? 0) * 1000)),
        title: `model retry #${e["attempt"]}: ${e["reason"] ?? e["error"]?.message ?? e["error"]?.code ?? "retrying"}`,
        data: {
          step: e["step"],
          purpose: e["purpose"],
          node: e["node"] ?? null,
          attempt: e["attempt"],
          delayS: e["delayS"],
          reason: e["reason"] ?? null,
          error: e["error"],
          shape: e["shape"] ?? null,
        },
        provenance: [],
      });
    } else if (kind === AiAgentEventKind.ModelFailed) {
      const request = [...requests].reverse().find((one) => one.step === Number(e["step"]));
      steps.push({
        ...base,
        id: `model_failure:${ref}`,
        kind: TraceKind.ModelFailure,
        parentId: request?.id ?? turnNode,
        at,
        ...(request === undefined ? {} : { endedAt: at, durationMs: span(request.at, at) }),
        title: `model failed: ${e["error"]?.message ?? e["error"]?.code ?? "failed"}`,
        data: {
          step: e["step"],
          purpose: e["purpose"],
          node: e["node"] ?? null,
          state: "failed",
          error: e["error"],
          shape: e["shape"] ?? null,
        },
        provenance: [],
      });
    } else if (kind === AiAgentEventKind.ModelCacheMissSuspected) {
      const request = [...requests].reverse().find((one) => one.step === Number(e["step"]));
      steps.push({
        ...base,
        id: `cache_miss:${ref}`,
        kind: TraceKind.CacheMiss,
        parentId: request?.id ?? turnNode,
        at,
        title: `cache miss suspected on ${e["model"]}: ${e["cacheWriteTokens"]} tokens written`,
        data: {
          step: e["step"],
          node: e["node"] ?? null,
          model: e["model"],
          inputTokens: e["inputTokens"],
          cacheWriteTokens: e["cacheWriteTokens"],
        },
        provenance: [],
      });
    } else if (kind === AiAgentEventKind.MessageAppended) {
      const message = e["message"] as Json;
      if (e["producedBy"] === "model" && message["id"] !== undefined && message["id"] !== null && lastResponse !== null) {
        const messageId = String(message["id"]);
        responseOfMessage.set(messageId, lastResponse);
        const held = steps.findIndex((node) => node.id === lastResponse);
        if (held >= 0) {
          const node = steps[held] as ITraceNode;
          const recorded = usageByMessage.get(messageId);
          const context = contextByMessage.get(messageId);
          steps[held] = {
            ...node,
            data: {
              ...node.data,
              messageId,
              costUsd: node.data["costUsd"] ?? recorded?.costUsd ?? null,
              promptDigest: node.data["promptDigest"] ?? context?.promptDigest ?? null,
            },
          };
        }
      }
      // A pass that made a block is the step of its own operation run.
      const compactions = stored
        .filter((one) => one.id === message["id"])
        .flatMap((one) => aiMessageExtensions(one, AiContextCompactedExtension))
        .filter((made) => made.summaryMessageId === null && (made.activeSummaryId !== null || made.shrunkToolUseIds.length > 0));
      compactions.forEach((made, index) => {
        const applied = made.activeSummaryId === null ? "shrunk tool results" : "applied a stored summary";
        steps.push({
          ...base,
          id: `${TraceKind.Summary}:${turn.id}:${ref}:${index}`,
          kind: TraceKind.Summary,
          parentId: turnNode,
          at,
          title: `compaction ${applied}: ${made.tokensBefore} -> ${made.tokensAfter} tokens`,
          data: {
            node: made.node,
            activeSummaryId: made.activeSummaryId,
            covers: made.covers.length,
            tokensBefore: made.tokensBefore,
            tokensAfter: made.tokensAfter,
            shrunkToolUseIds: made.shrunkToolUseIds,
            dedupedSkills: made.dedupedSkills,
          },
          provenance: [],
        });
      });
    } else if (kind === AiAgentEventKind.OperationCompleted || kind === AiAgentEventKind.OperationFailed || kind === AiAgentEventKind.OperationSkipped) {
      const run = e["run"] as Json;
      const attempts = (e["attempts"] ?? []) as Json[];
      const operation = String(run["operation"]);
      const stepKind = TRACE_KIND_OF_OPERATION[operation] ?? TraceKind.Operation;
      const id = `${stepKind}:${turn.id}:${run["id"]}`;
      const tokens = attempts.reduce((sum: number, one) => sum + Number(one["usage"]?.total_tokens ?? 0), 0);
      const why = run["skipReason"] ?? e["error"]?.message ?? null;
      const recalled = operation === OPERATIONS["memory.recall"].id ? recalledOf.find((one) => one.node === e["node"]) : undefined;
      steps.push({
        ...base,
        id,
        kind: stepKind,
        parentId: turnNode,
        at,
        title: `${operation} ${run["status"]}${why === null ? "" : ` (${textOf(String(why), 120)})`}: ${attempts.length} attempt${attempts.length === 1 ? "" : "s"}, ${tokens} tokens`,
        data: {
          operation,
          aspect: run["aspect"],
          runId: run["id"],
          node: e["node"],
          status: run["status"],
          trigger: run["trigger"],
          skipReason: run["skipReason"] ?? null,
          decidedBy: run["decidedBy"],
          result: run["result"] ?? null,
          refs: run["refs"] ?? {},
          error: e["error"] ?? null,
          required: e["required"] ?? false,
          ...(recalled === undefined ? {} : { facts: recalled.facts.map((fact) => ({ id: fact.id, kind: fact.kind, statement: fact.statement })) }),
          ...(operation === OPERATIONS["memory.extract"].id
            ? {
                found: ((run["result"] as Json | null)?.["items"] ?? []) as unknown[],
                model: attempts.length === 0 ? null : (attempts[attempts.length - 1] as Json)["model"],
                kept: written.map((fact) => ({ id: fact.id, kind: fact.kind, statement: fact.statement })),
              }
            : {}),
        },
        provenance: provenanceFor(records, ref, ["model", "provider"]),
      });
      for (const attempt of attempts) {
        steps.push({
          ...base,
          id: `${TraceKind.OperationAttempt}:${turn.id}:${run["id"]}:${attempt["n"]}`,
          kind: TraceKind.OperationAttempt,
          parentId: id,
          at,
          ...(attempt["latencyMs"] === null || attempt["latencyMs"] === undefined ? {} : { durationMs: Number(attempt["latencyMs"]) }),
          title: `attempt ${attempt["n"]} on ${attempt["endpoint"]} ${attempt["model"]}: ${attempt["status"]}`,
          data: {
            n: attempt["n"],
            endpoint: attempt["endpoint"],
            model: attempt["model"],
            provider: attempt["provider"] ?? null,
            status: attempt["status"],
            confidence: attempt["confidence"] ?? null,
            errorType: attempt["errorType"] ?? null,
            usage: attempt["usage"],
            generationId: attempt["generationId"] ?? null,
            shadow: attempt["shadow"] ?? false,
          },
          provenance: [],
        });
      }
    } else if (kind === SessionEventKind.TurnSeparator) {
      const separator = e["separator"] as TurnSeparator;
      steps.push({
        ...base,
        id: `separator:${ref}`,
        kind: TraceKind.Separator,
        parentId: turnNode,
        at,
        title: describeSeparator(separator),
        data: { ...separator },
        provenance: [],
      });
    } else if (kind === SessionEventKind.SkillLoaded) {
      const skills = e["skills"] as { name: string; size: number }[];
      const unresolved = e["unresolved"] as string[];
      steps.push({
        ...base,
        id: `skill:${ref}`,
        kind: TraceKind.Skill,
        parentId: turnNode,
        at,
        title: [...(skills.length > 0 ? [`loaded ${skills.map((one) => one.name).join(", ")}`] : []), ...(unresolved.length > 0 ? [`not found: ${unresolved.join(", ")}`] : [])].join("; "),
        data: { skills, unresolved, tools: e["tools"] },
        provenance: [],
      });
    } else if (kind === AiAgentEventKind.ToolApprovalRequested) {
      const call = e["call"] as Json;
      steps.push({
        ...base,
        id: `approval:${turn.id}:${call["callId"]}`,
        kind: TraceKind.Approval,
        parentId: `tool_call:${turn.id}:${call["callId"]}`,
        at,
        title: `approval asked for ${call["name"]}`,
        data: { tool: call["name"], input: call["input"], askId: e["askId"], access: e["access"], decision: "pending" },
        provenance: [],
      });
    } else if (kind === AiAgentEventKind.ToolApprovalAccepted || kind === AiAgentEventKind.ToolApprovalDenied) {
      const call = e["call"] as Json;
      const decision = kind === AiAgentEventKind.ToolApprovalAccepted ? "approved" : "denied";
      const id = `approval:${turn.id}:${call["callId"]}`;
      const held = steps.findIndex((node) => node.id === id);
      const decided = { decision, decidedBy: e["decidedBy"], automatic: e["automatic"] ?? false, ...(e["reason"] === undefined ? {} : { reason: e["reason"] }) };
      if (held >= 0) {
        const asked = steps[held] as ITraceNode;
        steps[held] = {
          ...asked,
          endedAt: at,
          durationMs: span(asked.at, at),
          title: `approval for ${call["name"]}: ${decision} by ${e["decidedBy"]}`,
          data: { ...asked.data, ...decided },
        };
      } else {
        steps.push({
          ...base,
          id,
          kind: TraceKind.Approval,
          parentId: `tool_call:${turn.id}:${call["callId"]}`,
          at,
          title: `approval for ${call["name"]}: ${decision} by ${e["decidedBy"]}`,
          data: { tool: call["name"], ...decided },
          provenance: [],
        });
      }
    } else if (kind === AiAgentEventKind.ToolStarted) {
      const call = e["call"] as Json;
      started.set(String(call["callId"]), at);
      steps.push(callNode(call, at, provenanceFor(records, ref, ["tool", "skill", "own"])));
    } else if (kind === AiAgentEventKind.ToolRepairRequested) {
      steps.push({
        ...base,
        id: `tool_repair:${ref}`,
        kind: TraceKind.ToolRepair,
        parentId: responseOfMessage.get(String(e["requestMessageId"])) ?? turnNode,
        at,
        title: `tool repair #${e["attempt"]} requested for ${(e["calls"] ?? []).map((call: Json) => call["name"]).join(", ")}`,
        data: { attempt: e["attempt"], calls: (e["calls"] ?? []).map((call: Json) => call["name"]), requestMessageId: e["requestMessageId"] },
        provenance: [],
      });
    } else if (kind === AiAgentEventKind.ToolRepaired) {
      const call = e["call"] as Json;
      steps.push({
        ...base,
        id: `tool_repair:${ref}`,
        kind: TraceKind.ToolRepair,
        parentId: `tool_call:${turn.id}:${call["callId"]}`,
        at,
        title: `tool repaired ${call["name"]}: ${(e["repaired"] ?? []).join(", ")}`,
        data: { tool: call["name"], repaired: e["repaired"] ?? [], hidden: e["hidden"] ?? false },
        provenance: [],
      });
    } else if (kind === AiAgentEventKind.ToolResult) {
      const call = e["call"] as Json;
      const callId = String(call["callId"]);
      const begun = started.get(callId);
      const output = call["result"]?.output ?? call["error"]?.message ?? "";
      if (begun === undefined) {
        steps.push(callNode(call, at, []));
      } else {
        const idx = steps.findIndex((node) => node.id === `tool_call:${turn.id}:${callId}`);
        if (idx >= 0) {
          const existing = steps[idx] as ITraceNode;
          steps[idx] = { ...existing, endedAt: at, durationMs: span(begun, at), data: { ...existing.data, state: call["state"] } };
        }
      }
      steps.push({
        ...base,
        id: `tool_result:${turn.id}:${callId}`,
        kind: TraceKind.ToolResult,
        parentId: `tool_call:${turn.id}:${callId}`,
        at,
        ...(begun === undefined ? {} : { endedAt: at, durationMs: span(begun, at) }),
        title: `tool result ${call["state"]}: ${textOf(output, 100)}`,
        data: {
          state: call["state"],
          output: typeof output === "string" ? output : JSON.stringify(output),
          isError: call["result"]?.isError ?? call["state"] !== "succeeded",
          error: call["error"] ?? null,
          resultMessageId: call["resultMessageId"],
        },
        provenance: [],
      });
    } else if (kind === AiAgentEventKind.AskRequested) {
      const ask = e["ask"] as Json;
      const call = e["call"] as Json | null;
      const id = `ask:${turn.id}:${ask["id"]}`;
      asks.set(String(ask["id"]), { index: steps.length, at });
      steps.push({
        ...base,
        id,
        kind: TraceKind.Ask,
        parentId: call === null ? turnNode : `tool_call:${turn.id}:${call["callId"]}`,
        at,
        title: `question asked: ${ask["title"] ?? ask["id"]}`,
        data: { askId: ask["id"], title: ask["title"] ?? null, questions: (ask["questions"] ?? []).length, decision: "pending" },
        provenance: [],
      });
    } else if (kind === AiAgentEventKind.AskAnswered || kind === AiAgentEventKind.AskDeclined || kind === AiAgentEventKind.AskExpired) {
      const ask = e["ask"] as Json;
      const decision = kind === AiAgentEventKind.AskAnswered ? "answered" : kind === AiAgentEventKind.AskDeclined ? "declined" : "expired";
      const open = asks.get(String(ask["id"]));
      if (open !== undefined) {
        const node = steps[open.index] as ITraceNode;
        steps[open.index] = {
          ...node,
          endedAt: at,
          durationMs: span(open.at, at),
          title: `question ${decision}: ${ask["title"] ?? ask["id"]}`,
          data: { ...node.data, decision, ...(decision === "expired" ? { state: "failed" } : {}), answer: e["answer"] ?? null },
        };
      } else {
        const call = e["call"] as Json | null;
        steps.push({
          ...base,
          id: `ask:${turn.id}:${ask["id"]}:${ref}`,
          kind: TraceKind.Ask,
          parentId: call === null ? turnNode : `tool_call:${turn.id}:${call["callId"]}`,
          at,
          title: `question ${decision}: ${ask["title"] ?? ask["id"]}`,
          data: { askId: ask["id"], title: ask["title"] ?? null, decision, answer: e["answer"] ?? null },
          provenance: [],
        });
      }
    } else if (kind === AiAgentEventKind.PermissionRequested) {
      const ask = e["ask"] as Json;
      const call = e["call"] as Json | null;
      const id = `permission:${turn.id}:${ask["id"]}`;
      permissions.set(String(ask["id"]), { index: steps.length, at });
      steps.push({
        ...base,
        id,
        kind: TraceKind.Permission,
        parentId: call === null ? turnNode : `tool_call:${turn.id}:${call["callId"]}`,
        at,
        title: `permission requested: ${ask["tool"] ?? ask["id"]}`,
        data: { askId: ask["id"], tool: ask["tool"] ?? null, decision: "pending" },
        provenance: [],
      });
    } else if (kind === AiAgentEventKind.PermissionApproved || kind === AiAgentEventKind.PermissionDenied) {
      const ask = e["ask"] as Json;
      const decision = kind === AiAgentEventKind.PermissionApproved ? "approved" : "denied";
      const open = permissions.get(String(ask["id"]));
      const decided = { decision, decidedBy: e["decidedBy"], ...(e["duration"] === undefined ? {} : { duration: e["duration"] }), ...(e["reason"] === undefined ? {} : { reason: e["reason"], state: "denied" }) };
      if (open !== undefined) {
        const node = steps[open.index] as ITraceNode;
        steps[open.index] = {
          ...node,
          endedAt: at,
          durationMs: span(open.at, at),
          title: `permission ${decision} by ${e["decidedBy"]}`,
          data: { ...node.data, ...decided },
        };
      } else {
        const call = e["call"] as Json | null;
        steps.push({
          ...base,
          id: `permission:${turn.id}:${ask["id"]}:${ref}`,
          kind: TraceKind.Permission,
          parentId: call === null ? turnNode : `tool_call:${turn.id}:${call["callId"]}`,
          at,
          title: `permission ${decision} by ${e["decidedBy"]}`,
          data: { askId: ask["id"], ...decided },
          provenance: [],
        });
      }
    } else if (kind === AiAgentEventKind.HookStarted) {
      const key = `${e["hookId"]}:${e["hookEvent"]}`;
      hooks.set(key, { index: steps.length, at });
      steps.push({
        ...base,
        id: `hook:${ref}`,
        kind: TraceKind.Hook,
        parentId: turnNode,
        at,
        title: `hook ${e["hookId"]} (${e["hookEvent"]})`,
        data: { hookId: e["hookId"], hookEvent: e["hookEvent"], hookKind: e["hookKind"], status: "running" },
        provenance: [],
      });
    } else if (kind === AiAgentEventKind.HookCompleted || kind === AiAgentEventKind.HookFailed) {
      const key = `${e["hookId"]}:${e["hookEvent"]}`;
      const open = hooks.get(key);
      hooks.delete(key);
      const failed = kind === AiAgentEventKind.HookFailed;
      const elapsed = Number(e["elapsedMs"] ?? 0);
      const details = failed
        ? { status: "failed", state: "failed", error: e["error"], timedOut: e["timedOut"] ?? false, blocked: e["blocked"] ?? false }
        : { status: "completed", decision: e["decision"] ?? null };
      if (open !== undefined) {
        const node = steps[open.index] as ITraceNode;
        steps[open.index] = {
          ...node,
          endedAt: at,
          durationMs: elapsed > 0 ? elapsed : span(open.at, at),
          title: `hook ${e["hookId"]} (${e["hookEvent"]}): ${failed ? `failed — ${e["error"]}` : (e["decision"] ?? "ok")}`,
          data: { ...node.data, ...details },
        };
      } else {
        steps.push({
          ...base,
          id: `hook:${ref}`,
          kind: TraceKind.Hook,
          parentId: turnNode,
          at,
          endedAt: at,
          durationMs: elapsed,
          title: `hook ${e["hookId"]} (${e["hookEvent"]}): ${failed ? `failed — ${e["error"]}` : (e["decision"] ?? "ok")}`,
          data: { hookId: e["hookId"], hookEvent: e["hookEvent"], hookKind: e["hookKind"], ...details },
          provenance: [],
        });
      }
    } else if (kind === AiAgentEventKind.GraphRouted) {
      steps.push({
        ...base,
        id: `graph_route:${ref}`,
        kind: TraceKind.GraphRoute,
        parentId: turnNode,
        at,
        title: `routed ${e["fromNode"]} -> ${e["toNode"] ?? e["ends"] ?? "end"} (${e["label"]})`,
        data: { step: e["step"], fromNode: e["fromNode"], toNode: e["toNode"] ?? null, edge: e["edge"], label: e["label"], ends: e["ends"] ?? null, by: e["by"] },
        provenance: [],
      });
    } else if (kind === AiAgentEventKind.GraphBudgetChecked) {
      if (e["spent"] !== null && e["spent"] !== undefined) {
        steps.push({
          ...base,
          id: `budget_check:${ref}`,
          kind: TraceKind.BudgetCheck,
          parentId: turnNode,
          at,
          title: `budget limit reached: ${e["spent"]}`,
          data: { step: e["step"], spent: e["spent"], remaining: e["remaining"] },
          provenance: [],
        });
      }
    } else if (kind === AiAgentEventKind.TurnSuspended) {
      suspensions.push({ index: steps.length, at, step: Number(e["step"]) });
      steps.push({
        ...base,
        id: `suspension:${ref}`,
        kind: TraceKind.Suspension,
        parentId: turnNode,
        at,
        title: `turn suspended at ${e["node"]}`,
        data: { node: e["node"], step: e["step"], waiting: e["waiting"] ?? [] },
        provenance: [],
      });
    } else if (kind === AiAgentEventKind.TurnResumed) {
      const open = suspensions.pop();
      const waited = Number(e["waitedMs"] ?? 0);
      if (open !== undefined) {
        const node = steps[open.index] as ITraceNode;
        steps[open.index] = {
          ...node,
          endedAt: at,
          durationMs: waited > 0 ? waited : span(open.at, at),
          title: `turn suspended at ${node.data["node"]} and resumed`,
          data: { ...node.data, waitedMs: waited, resolved: e["resolved"] ?? [] },
        };
      } else {
        steps.push({
          ...base,
          id: `suspension:${ref}`,
          kind: TraceKind.Suspension,
          parentId: turnNode,
          at,
          durationMs: waited,
          title: `turn resumed at ${e["node"]}`,
          data: { node: e["node"], step: e["step"], waitedMs: waited, resolved: e["resolved"] ?? [] },
          provenance: [],
        });
      }
    } else if (kind === AiAgentEventKind.ControlApplied || kind === AiAgentEventKind.ControlRejected) {
      const rejected = kind === AiAgentEventKind.ControlRejected;
      steps.push({
        ...base,
        id: `control:${ref}`,
        kind: TraceKind.Control,
        parentId: turnNode,
        at,
        title: rejected ? `control ${e["command"]} rejected: ${e["reason"]}` : `control ${e["command"]} applied at ${e["atBoundary"]}`,
        data: {
          command: e["command"],
          ...(rejected ? { state: "failed", reason: e["reason"] } : { commandId: e["commandId"], atBoundary: e["atBoundary"], by: e["by"] ?? null }),
        },
        provenance: [],
      });
    }
  }

  out.add({
    ...base,
    id: turnNode,
    kind: TraceKind.Turn,
    parentId,
    at: iso(turn.startedAt),
    endedAt: iso(turn.endedAt),
    durationMs: turn.startedAt !== null && turn.endedAt !== null ? span(iso(turn.startedAt), iso(turn.endedAt)) : 0,
    title: `turn ${turn.state}: ${turn.stepsCount} model calls, ${turn.toolCallsCount} tool calls, ${turn.inputTokens} in / ${turn.outputTokens} out tokens`,
    data: {
      state: turn.state,
      steps: turn.stepsCount,
      toolCalls: turn.toolCallsCount,
      usage: {
        inputTokens: turn.inputTokens,
        outputTokens: turn.outputTokens,
        cacheReadTokens: turn.cacheReadTokens,
        cacheWriteTokens: turn.cacheWriteTokens,
      },
      costUsd: turn.costUsd,
      eventUsage: { inputTokens: usageIn, outputTokens: usageOut },
      worker: turn.claimedBy,
      model: turn.model,
      harness: turn.harness,
    },
    provenance: harness,
  });
  for (const node of steps) {
    out.add(node);
  }
}

export async function buildSessionTrace(source: ITraceSource, sessionId: string): Promise<ISessionTrace> {
  const out = new Collector();
  const uow = source.env.uow;
  const deliveredBy = new Map<string, string>();
  const root = await loadSession(source.env, sessionId, source.caller);

  const walk = async (session: Session, parentId: string | null): Promise<void> => {
    out.sessions.push({ id: session.id, parentSessionId: session.parentSessionId, agentRef: session.agentRef, sessionType: session.sessionType });
    const sessionNode = `session:${session.id}`;
    const turns = session.activeTimelineId === null ? [] : await uow.turns.onTimeline(session.activeTimelineId);
    const totalIn = turns.reduce((sum, turn) => sum + turn.inputTokens, 0);
    const totalOut = turns.reduce((sum, turn) => sum + turn.outputTokens, 0);
    const totalRead = turns.reduce((sum, turn) => sum + turn.cacheReadTokens, 0);
    const totalWrite = turns.reduce((sum, turn) => sum + turn.cacheWriteTokens, 0);
    const totalDuration = turns.reduce((sum, turn) => sum + turn.durationMs, 0);
    const pricedCosts = turns.map((turn) => turn.costUsd).filter((cost): cost is string => cost !== null);
    const sessionCost = turns.length > 0 && pricedCosts.length === turns.length ? sumUsd(pricedCosts) : null;
    const endedDates = turns.map((turn) => turn.endedAt).filter((value): value is Date => value !== null);
    const latestEnd = endedDates.length === 0 ? undefined : iso(new Date(Math.max(...endedDates.map((date) => date.getTime()))));
    out.add({
      id: sessionNode,
      kind: TraceKind.Session,
      parentId,
      sessionId: session.id,
      at: iso(session.createdAt),
      ...(latestEnd === undefined ? {} : { endedAt: latestEnd }),
      ...(turns.length === 0 ? {} : { durationMs: totalDuration }),
      title: `session ${session.sessionType} "${session.agentRef}"`,
      data: {
        title: session.title,
        agentRef: session.agentRef,
        sessionType: session.sessionType,
        ownerId: session.ownerId,
        parentSessionId: session.parentSessionId,
        parentTurnId: session.parentTurnId,
        parentCallId: session.parentCallId,
        labels: session.labels,
        usage: {
          inputTokens: totalIn,
          outputTokens: totalOut,
          cacheReadTokens: totalRead,
          cacheWriteTokens: totalWrite,
        },
        costUsd: sessionCost,
      },
      provenance: [],
    });
    for (const turn of turns) {
      await addTurn(source, out, session, turn, sessionNode);
    }
    for (const job of await uow.jobs.listBySession(session.id)) {
      if (job.deliveredTurnId !== null) {
        deliveredBy.set(job.deliveredTurnId, `job:${job.id}`);
      }
      out.add({
        id: `job:${job.id}`,
        kind: TraceKind.Job,
        parentId: `tool_call:${job.turnId}:${job.callId}`,
        sessionId: session.id,
        turnId: job.turnId,
        at: iso(job.startedAt),
        ...(job.finishedAt === null ? {} : { endedAt: iso(job.finishedAt), durationMs: span(iso(job.startedAt), iso(job.finishedAt)) }),
        title: `job ${job.id} (${job.tool}) ${job.state}${job.output === null ? "" : `: ${textOf(job.output, 80)}`}`,
        data: {
          jobId: job.id,
          tool: job.tool,
          state: job.state,
          output: job.output,
          error: job.error,
          childSessionId: job.childSessionId,
          delivery: job.delivery,
          deliveredTurnId: job.deliveredTurnId,
        },
        provenance: [],
      });
    }
    for (const child of await uow.sessions.childrenOf(session.id)) {
      await walk(child, child.parentCallId === null || child.parentTurnId === null ? sessionNode : `tool_call:${child.parentTurnId}:${child.parentCallId.replace(/#\d+$/, "")}`);
    }
  };
  await walk(root, null);

  const known = new Set(out.sessions.map((one) => one.id));
  for (const ask of await uow.approvalAsks.ofRoot(root.id)) {
    if (!known.has(ask.raisedSessionId)) {
      continue;
    }
    const asking = out.nodes.find(
      (node) => node.kind === TraceKind.ToolCall && node.turnId === ask.raisedTurnId && ask.askId.includes(String(node.data["toolUseId"])),
    );
    const approval = asking === undefined ? undefined : `approval:${asking.turnId}:${asking.data["callId"]}`;
    out.add({
      id: `escalated_approval:${ask.id}`,
      kind: TraceKind.EscalatedApproval,
      parentId: approval !== undefined && out.ids.has(approval) ? approval : (asking?.id ?? `turn:${ask.raisedTurnId}`),
      sessionId: ask.raisedSessionId,
      turnId: ask.raisedTurnId,
      at: iso(ask.createdAt),
      ...(ask.answeredAt === null ? {} : { endedAt: iso(ask.answeredAt), durationMs: span(iso(ask.createdAt), iso(ask.answeredAt)) }),
      title: `approval for ${ask.tool} raised in a sub-agent session and answered at the origin: ${ask.state}${ask.answeredBy === null ? "" : ` by ${ask.answeredBy}`}`,
      data: {
        tool: ask.tool,
        input: ask.toolInput,
        state: ask.state,
        answeredBy: ask.answeredBy,
        rootSessionId: ask.rootSessionId,
        raisedSessionId: ask.raisedSessionId,
        path: ask.path,
      },
      provenance: [],
    });
  }

  const ordered = out.nodes
    .map((node): ITraceNode => (node.kind === TraceKind.Turn && deliveredBy.has(node.turnId!) ? { ...node, parentId: deliveredBy.get(node.turnId!)! } : node))
    .map((node, index) => ({ node, index }))
    .sort((a, b) => (a.node.at < b.node.at ? -1 : a.node.at > b.node.at ? 1 : a.index - b.index))
    .map((one) => one.node);
  return { sessionId, nodes: ordered, sessions: out.sessions, problems: traceProblems(ordered) };
}

export function traceProblems(nodes: readonly ITraceNode[]): string[] {
  const problems: string[] = [];
  const ids = new Set(nodes.map((node) => node.id));
  const roots = nodes.filter((node) => node.parentId === null);
  if (roots.length !== 1) {
    problems.push(`expected one root, found ${roots.length}`);
  }
  for (const node of nodes) {
    if (node.parentId !== null && !ids.has(node.parentId)) {
      problems.push(`${node.id} hangs from ${node.parentId}, which the trace does not have`);
    }
    if (node.kind === TraceKind.ToolCall && !ids.has(`tool_result:${node.turnId}:${node.data["callId"]}`)) {
      problems.push(`${node.id} has no result`);
    }
  }
  for (const turn of nodes.filter((node) => node.kind === TraceKind.Turn)) {
    const models = nodes.filter((node) => node.turnId === turn.turnId && node.kind === TraceKind.ModelResponse).length;
    const calls = nodes.filter((node) => node.turnId === turn.turnId && node.kind === TraceKind.ToolCall).length;
    if (models !== Number(turn.data["steps"])) {
      problems.push(`${turn.id} counted ${turn.data["steps"]} model calls but the trace has ${models}`);
    }
    if (calls !== Number(turn.data["toolCalls"])) {
      problems.push(`${turn.id} counted ${turn.data["toolCalls"]} tool calls but the trace has ${calls}`);
    }
  }
  return problems;
}

function cacheUsage(usage: Json): Json {
  const counts = {
    inputTokens: Number(usage.inputTokens ?? 0),
    outputTokens: Number(usage.outputTokens ?? 0),
    cacheReadTokens: Number(usage.cacheReadTokens ?? 0),
    cacheWriteTokens: Number(usage.cacheWriteTokens ?? 0),
    reasoningTokens: Number(usage.reasoningTokens ?? 0),
  };
  return { ...counts, cacheHitRate: cacheHitRate(counts) };
}

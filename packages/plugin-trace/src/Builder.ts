import type { IProvenanceRecord } from "@agent-harness/kernel";

import { AiMemoryRecalledExtension } from "@agent-harness/agent/records/Recall";
import { type AiCaller, OPERATIONS, cacheHitRate, aiMessageExtensions } from "@agent-harness/core";
import { SessionEventKind, describeSeparator, type TurnSeparator, type Session, type SessionTurn } from "@agent-harness/sessions";
import { streamTurnTrace, loadSession, type SessionEnv } from "@agent-harness/sessions/services";
import { AiAgentEventKind } from "@agent-harness/agent";

/** What a step of a trace is. */
export const TraceKind = {
  Session: "session",
  Turn: "turn",
  ModelRequest: "model_request",
  ModelResponse: "model_response",
  ToolCall: "tool_call",
  ToolResult: "tool_result",
  Approval: "approval",
  EscalatedApproval: "escalated_approval",
  Job: "job",
  /** A run of an operation that has no step of its own (the title, a decision, a permission check, the catalogue pick, a turn summary): its status, result and what it made. */
  Operation: "operation",
  /** One executor the run tried: its endpoint, model, status, confidence and usage. */
  OperationAttempt: "operation_attempt",
  /** A compaction: the run of `summaries.session` (or the attempt that failed). */
  Summary: "summary",
  /** What recall gave a turn: the run of `memory.recall`, the facts injected and what judged them. */
  MemoryRecalled: "memory_recalled",
  /** What a turn's fact extraction kept: the run of `memory.extract`, the facts written. */
  MemoryExtracted: "memory_extracted",
  /** What changed since the timeline's previous turn (model, reasoning, a day gap, a branch): a label between turns, never context. */
  Separator: "separator",
  Skill: "skill",
} as const;
export type TraceKind = (typeof TraceKind)[keyof typeof TraceKind];

/** The step kind of the operations that have one of their own; every other operation's run is an `operation` step. */
const TRACE_KIND_OF_OPERATION: Readonly<Record<string, TraceKind>> = {
  [OPERATIONS["summaries.session"].id]: TraceKind.Summary,
  [OPERATIONS["memory.recall"].id]: TraceKind.MemoryRecalled,
  [OPERATIONS["memory.extract"].id]: TraceKind.MemoryExtracted,
};

/** Which plugin provided something, as the kernel recorded it when the call was made. */
export interface ITraceProvenance {
  readonly kind: string;
  readonly registry: string;
  readonly id: string;
  /** The plugin row; `null`: nothing provided it (an agent's own tool, or the plugin was gone). */
  readonly plugin: string | null;
  readonly bundle?: string;
  readonly version?: string;
  readonly swaps?: number;
  /** The boot of the kernel that noted it. */
  readonly boot?: string;
}

export interface ITraceNode {
  /** `<kind>:<key>`: unique in the trace. */
  readonly id: string;
  readonly kind: TraceKind;
  /** The step this one hangs from; `null` for the root of the trace only. */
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
  /** Every step of the session and of every sub-agent session below it, in the order they began. */
  readonly nodes: readonly ITraceNode[];
  readonly sessions: readonly { readonly id: string; readonly parentSessionId: string | null; readonly agentRef: string; readonly sessionType: string }[];
  /** Why the trace cannot be trusted as complete: steps with no parent, a call with no result; empty for a sound one. */
  readonly problems: readonly string[];
}

/** What a trace is built from: the stores of a deployment, and who may read them. No plugin and no registry is consulted. */
export interface ITraceSource {
  readonly env: SessionEnv;
  readonly caller: AiCaller;
  /** The provenance archived for a turn (`TraceArchive.read`, or `readProvenance` over its folder). */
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

/** Collects the steps of one build. */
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

/** A turn's steps, from its stored events (the trace store) and its stored provenance. */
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

  // what recall injected and what extraction found are records of the turn's own transcript (stored messages), so a trace shows them
  // as the turn saw them, whatever became of the facts since
  const stored = (await source.env.uow.messages.ofTurns([turn.id])).map((row) => row.message);
  const recalledOf = stored.flatMap((message) => aiMessageExtensions(message, AiMemoryRecalledExtension));
  const written = (await source.env.uow.memories.ofSession(session.id)).filter((fact) => fact.sourceTurnId === turn.id);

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
          address: e["address"],
          messages: (e["context"]?.messages ?? []).length,
          tools: (e["context"]?.tools ?? []).map((tool: Json) => tool["name"]),
        },
        provenance: provenanceFor(records, ref, ["model", "provider"]),
      });
    } else if (kind === AiAgentEventKind.ModelGenerated) {
      const request = [...requests].reverse().find((one) => one.step === Number(e["step"]));
      const usage = e["generation"]?.usage ?? {};
      usageIn += Number(usage.inputTokens ?? 0);
      usageOut += Number(usage.outputTokens ?? 0);
      const asked = (e["generation"]?.message?.content ?? []).filter((part: Json) => part["kind"] === "tool_use").map((part: Json) => part["name"]);
      lastResponse = `model_response:${ref}`;
      steps.push({
        ...base,
        id: lastResponse,
        kind: TraceKind.ModelResponse,
        parentId: request?.id ?? turnNode,
        at,
        ...(request === undefined ? {} : { durationMs: span(request.at, at) }),
        title: `model response: ${asked.length > 0 ? `asks for ${asked.join(", ")}` : "final answer"}`,
        data: {
          stopReason: e["generation"]?.stopReason,
          usage: cacheUsage(usage),
          requestedTools: asked,
          address: e["address"],
        },
        provenance: [],
      });
    } else if (kind === AiAgentEventKind.MessageAppended) {
      const message = e["message"] as Json;
      if (e["producedBy"] === "model" && message["id"] !== undefined && message["id"] !== null && lastResponse !== null) {
        responseOfMessage.set(String(message["id"]), lastResponse);
        const held = steps.findIndex((node) => node.id === lastResponse);
        if (held >= 0) {
          const node = steps[held] as ITraceNode;
          steps[held] = { ...node, data: { ...node.data, messageId: message["id"] } };
        }
      }
    } else if (kind === AiAgentEventKind.OperationCompleted || kind === AiAgentEventKind.OperationFailed || kind === AiAgentEventKind.OperationSkipped) {
      // one event per run: the run is a step, each executor attempt a step below it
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
        // decided without being asked (the run allowed it): the decision is the whole step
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
    } else if (kind === AiAgentEventKind.ToolResult) {
      const call = e["call"] as Json;
      const begun = started.get(String(call["callId"]));
      const output = call["result"]?.output ?? call["error"]?.message ?? "";
      if (begun === undefined) {
        // a call that never started (denied, or refused) is made from its result
        steps.push(callNode(call, at, []));
      }
      steps.push({
        ...base,
        id: `tool_result:${turn.id}:${call["callId"]}`,
        kind: TraceKind.ToolResult,
        parentId: `tool_call:${turn.id}:${call["callId"]}`,
        at,
        ...(begun === undefined ? {} : { durationMs: span(begun, at) }),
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
      usage: { inputTokens: turn.inputTokens, outputTokens: turn.outputTokens },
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

/**
 * The explanation of a session, from stored data alone: its turns, their model requests and responses, tool calls and results,
 * approvals (the loop's, and the ones a sub-agent raised at the origin session), the sub-agent sessions below it and the jobs it
 * started, each step naming the step it hangs from, with which plugin (row, bundle hash, version) served the model, the tool and
 * the harness when it was called. It reads the session stores, the turn trace and the provenance archive: nothing live.
 */
export async function buildSessionTrace(source: ITraceSource, sessionId: string): Promise<ISessionTrace> {
  const out = new Collector();
  const uow = source.env.uow;
  /** The turn a job's end started, to the job: that turn hangs from the job it delivers. */
  const deliveredBy = new Map<string, string>();
  // the caller must be able to view it: a session they may not see is not found (a coded refusal, not a plain Error)
  const root = await loadSession(source.env, sessionId, source.caller);

  const walk = async (session: Session, parentId: string | null): Promise<void> => {
    out.sessions.push({ id: session.id, parentSessionId: session.parentSessionId, agentRef: session.agentRef, sessionType: session.sessionType });
    const sessionNode = `session:${session.id}`;
    out.add({
      id: sessionNode,
      kind: TraceKind.Session,
      parentId,
      sessionId: session.id,
      at: iso(session.createdAt),
      title: `session ${session.sessionType} "${session.agentRef}"`,
      data: {
        agentRef: session.agentRef,
        sessionType: session.sessionType,
        ownerId: session.ownerId,
        parentSessionId: session.parentSessionId,
        parentTurnId: session.parentTurnId,
        parentCallId: session.parentCallId,
      },
      provenance: [],
    });
    const turns = session.activeTimelineId === null ? [] : await uow.turns.onTimeline(session.activeTimelineId);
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
      await walk(child, child.parentCallId === null || child.parentTurnId === null ? sessionNode : `tool_call:${child.parentTurnId}:${child.parentCallId}`);
    }
  };
  await walk(root, null);

  // the approvals sub-agents raised at the origin session: each hangs from the step that asked, in the session that raised it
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

  // in the order the steps began; a step keeps its place among equals
  const ordered = out.nodes
    .map((node): ITraceNode => (node.kind === TraceKind.Turn && deliveredBy.has(node.turnId!) ? { ...node, parentId: deliveredBy.get(node.turnId!)! } : node))
    .map((node, index) => ({ node, index }))
    .sort((a, b) => (a.node.at < b.node.at ? -1 : a.node.at > b.node.at ? 1 : a.index - b.index))
    .map((one) => one.node);
  return { sessionId, nodes: ordered, sessions: out.sessions, problems: traceProblems(ordered) };
}

/**
 * What is wrong with a trace as an explanation: a step that names a parent the trace does not have, more than one root, a
 * tool call with no result, or a turn whose own counts of model and tool calls are more than the trace holds.
 */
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
  // what the turn row counted is in the trace: a turn whose events were lost is not explained by the steps that are left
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

/** What a model response's trace node shows of its usage: the counts, and the share of the input the provider's cache served. */
function cacheUsage(usage: Json): Json {
  const counts = {
    inputTokens: Number(usage.inputTokens ?? 0),
    outputTokens: Number(usage.outputTokens ?? 0),
    cacheReadTokens: Number(usage.cacheReadTokens ?? 0),
    cacheWriteTokens: Number(usage.cacheWriteTokens ?? 0),
  };
  return { ...counts, cacheHitRate: cacheHitRate(counts) };
}

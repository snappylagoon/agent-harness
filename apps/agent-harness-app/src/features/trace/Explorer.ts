import type { TraceNode } from "./Trace";
import { buildTree, costOf, failureOf } from "./Trace";
import type { TreeNode } from "./Trace";
import { asDict, asString, isDict, pick, show } from "../../lib/Json";


export const TraceExplorerView = {
  Trace: "trace",
  Timeline: "timeline",
  Thread: "thread",
  Lines: "lines",
} as const;
export type TraceExplorerView = (typeof TraceExplorerView)[keyof typeof TraceExplorerView];

export const TraceScopeMode = {
  Turn: "turn",
  Session: "session",
} as const;
export type TraceScopeMode = (typeof TraceScopeMode)[keyof typeof TraceScopeMode];

export const TraceSpanKind = {
  Session: "session",
  Turn: "turn",
  Model: "model",
  Tool: "tool",
  Approval: "approval",
  Operation: "operation",
  Summary: "summary",
  Hook: "hook",
  Skill: "skill",
  Event: "event",
} as const;
export type TraceSpanKind = (typeof TraceSpanKind)[keyof typeof TraceSpanKind];

export type TraceSpanUsage = {
  readonly totalTokens: number;
  readonly promptTokens: number;
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens: number;
};

export type TraceSpan = {
  readonly id: string;
  readonly parentId: string | null;
  readonly kind: TraceSpanKind;
  readonly rawKind: string;
  readonly sessionId: string;
  readonly turnId: string | null;
  readonly label: string;
  readonly subtitle: string;
  readonly modelAddress: string | null;
  readonly toolName: string | null;
  readonly messageId: string | null;
  readonly promptDigest: string | null;
  readonly step: number | null;
  readonly at: string;
  readonly endedAt: string | null;
  readonly durationMs: number | null;
  readonly firstTokenMs: number | null;
  readonly slotWaitMs: number | null;
  readonly usage: TraceSpanUsage | null;
  readonly costUsd: string | null;
  readonly failure: string | null;
  readonly input: unknown;
  readonly output: unknown;
  readonly text: string;
  readonly reasoning: string;
  readonly nodes: readonly TraceNode[];
  readonly provenance: TraceNode["provenance"];
  readonly data: Readonly<Record<string, unknown>>;
};

export type TraceExplorerState = {
  readonly view: TraceExplorerView;
  readonly scope: TraceScopeMode;
  readonly selectedSpanId: string | null;
  readonly collapsedIds: ReadonlySet<string>;
  readonly query: string;
  readonly rawJsonOpen: boolean;
};

export const TraceExplorerEventKind = {
  SetView: "set_view",
  SetScope: "set_scope",
  SelectSpan: "select_span",
  ToggleCollapse: "toggle_collapse",
  ExpandAll: "expand_all",
  CollapseAll: "collapse_all",
  SetQuery: "set_query",
  ToggleRawJson: "toggle_raw_json",
} as const;
export type TraceExplorerEventKind = (typeof TraceExplorerEventKind)[keyof typeof TraceExplorerEventKind];

export type TraceExplorerEvent =
  | { readonly kind: typeof TraceExplorerEventKind.SetView; readonly view: TraceExplorerView }
  | { readonly kind: typeof TraceExplorerEventKind.SetScope; readonly scope: TraceScopeMode }
  | { readonly kind: typeof TraceExplorerEventKind.SelectSpan; readonly spanId: string | null }
  | { readonly kind: typeof TraceExplorerEventKind.ToggleCollapse; readonly spanId: string }
  | { readonly kind: typeof TraceExplorerEventKind.ExpandAll }
  | { readonly kind: typeof TraceExplorerEventKind.CollapseAll; readonly ids: readonly string[] }
  | { readonly kind: typeof TraceExplorerEventKind.SetQuery; readonly query: string }
  | { readonly kind: typeof TraceExplorerEventKind.ToggleRawJson };

export function initialExplorerState(initialSpanId: string | null = null): TraceExplorerState {
  return {
    view: TraceExplorerView.Trace,
    scope: TraceScopeMode.Session,
    selectedSpanId: initialSpanId,
    collapsedIds: new Set<string>(),
    query: "",
    rawJsonOpen: false,
  };
}

export function reduceTraceExplorer(state: TraceExplorerState, event: TraceExplorerEvent): TraceExplorerState {
  switch (event.kind) {
    case TraceExplorerEventKind.SetView:
      return state.view === event.view ? state : { ...state, view: event.view };
    case TraceExplorerEventKind.SetScope:
      return state.scope === event.scope ? state : { ...state, scope: event.scope };
    case TraceExplorerEventKind.SelectSpan:
      return state.selectedSpanId === event.spanId ? state : { ...state, selectedSpanId: event.spanId };
    case TraceExplorerEventKind.ToggleCollapse: {
      const next = new Set(state.collapsedIds);
      if (next.has(event.spanId)) next.delete(event.spanId);
      else next.add(event.spanId);
      return { ...state, collapsedIds: next };
    }
    case TraceExplorerEventKind.ExpandAll:
      return state.collapsedIds.size === 0 ? state : { ...state, collapsedIds: new Set<string>() };
    case TraceExplorerEventKind.CollapseAll:
      return { ...state, collapsedIds: new Set(event.ids) };
    case TraceExplorerEventKind.SetQuery:
      return state.query === event.query ? state : { ...state, query: event.query };
    case TraceExplorerEventKind.ToggleRawJson:
      return { ...state, rawJsonOpen: !state.rawJsonOpen };
  }
}

const asCount = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
};

const asNullableMs = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
};

export function usageOfData(data: Readonly<Record<string, unknown>>): TraceSpanUsage | null {
  const raw = isDict(data["usage"]) ? data["usage"] : data;
  const hasAny = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "prompt_tokens", "completion_tokens", "total_tokens"].some(
    (key) => raw[key] !== undefined && raw[key] !== null,
  );
  if (!hasAny) return null;
  const inputTokens = asCount(pick(raw, "inputTokens", "input_tokens", "prompt_tokens"));
  const completionTokens = asCount(pick(raw, "outputTokens", "output_tokens", "completion_tokens"));
  const cacheReadTokens = asCount(pick(raw, "cacheReadTokens", "cache_read_tokens"));
  const cacheWriteTokens = asCount(pick(raw, "cacheWriteTokens", "cache_write_tokens"));
  const reasoningTokens = asCount(pick(raw, "reasoningTokens", "reasoning_tokens"));
  const promptTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
  const totalTokens = raw["total_tokens"] !== undefined ? Math.max(promptTokens + completionTokens, asCount(raw["total_tokens"])) : promptTokens + completionTokens;
  return {
    totalTokens,
    promptTokens,
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    completionTokens,
    reasoningTokens,
  };
}

function spanKindOf(rawKind: string): TraceSpanKind {
  switch (rawKind) {
    case "session":
      return TraceSpanKind.Session;
    case "turn":
      return TraceSpanKind.Turn;
    case "model_request":
    case "model_response":
    case "model_retry":
    case "model_failure":
    case "cache_miss":
      return TraceSpanKind.Model;
    case "tool_call":
    case "tool_result":
    case "tool_repair":
    case "job":
      return TraceSpanKind.Tool;
    case "approval":
    case "escalated_approval":
    case "ask":
    case "permission":
      return TraceSpanKind.Approval;
    case "operation":
    case "operation_attempt":
    case "memory_recalled":
    case "memory_extracted":
      return TraceSpanKind.Operation;
    case "summary":
      return TraceSpanKind.Summary;
    case "hook":
      return TraceSpanKind.Hook;
    case "skill":
      return TraceSpanKind.Skill;
    default:
      return TraceSpanKind.Event;
  }
}

export function cleanModelName(address: string | null): string | null {
  if (address === null || address.trim() === "") return null;
  const colon = address.indexOf(":");
  const model = colon >= 0 && colon + 1 < address.length ? address.slice(colon + 1) : address;
  const slash = model.lastIndexOf("/");
  return slash >= 0 && slash + 1 < model.length ? model.slice(slash + 1) : model;
}

function spanLabelOf(rawKind: string, title: string, data: Readonly<Record<string, unknown>>): string {
  switch (rawKind) {
    case "session": {
      const named = asString(data["title"]);
      const agent = asString(data["agentRef"]);
      return named !== "" ? named : agent !== "" ? agent : title;
    }
    case "turn":
      return "turn";
    case "model_request":
    case "model_response": {
      const address = asString(data["address"]) || asString(data["model"]);
      return cleanModelName(address) ?? (address !== "" ? address : title);
    }
    case "tool_call":
    case "tool_result": {
      const tool = asString(data["tool"]) || asString(data["name"]);
      return tool !== "" ? tool : title;
    }
    case "approval":
    case "escalated_approval": {
      const tool = asString(data["tool"]);
      return tool !== "" ? `approval: ${tool}` : "approval";
    }
    case "operation":
    case "memory_recalled":
    case "memory_extracted": {
      const op = asString(data["operation"]);
      return op !== "" ? op : title;
    }
    case "summary":
      return "compaction";
    case "hook": {
      const id = asString(data["hookId"]);
      return id !== "" ? `hook: ${id}` : title;
    }
    case "skill": {
      const skills = Array.isArray(data["skills"]) ? data["skills"].map((s) => (isDict(s) ? asString(s["name"]) : "")).filter(Boolean) : [];
      return skills.length > 0 ? `skill: ${skills.join(", ")}` : "skill";
    }
    default:
      return title;
  }
}

/**
 * Merges paired request/response and call/result nodes into unified spans while preserving parent-child hierarchy:
 * - A `model_response` hanging from a `model_request` merges into the `model_request` span; children of the response re-hang from the merged span.
 * - A `tool_result` hanging from a `tool_call` merges into the `tool_call` span; children of the result re-hang from the merged span.
 */
export function buildTraceSpans(nodes: readonly TraceNode[]): TraceSpan[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const responseByRequest = new Map<string, TraceNode>();
  const resultByCall = new Map<string, TraceNode>();
  const absorbed = new Map<string, string>();

  for (const node of nodes) {
    if (node.kind === "model_response" && node.parentId !== null) {
      const parent = byId.get(node.parentId);
      if (parent?.kind === "model_request" && !responseByRequest.has(parent.id)) {
        responseByRequest.set(parent.id, node);
        absorbed.set(node.id, parent.id);
      }
    } else if (node.kind === "tool_result" && node.parentId !== null) {
      const parent = byId.get(node.parentId);
      if (parent?.kind === "tool_call" && !resultByCall.has(parent.id)) {
        resultByCall.set(parent.id, node);
        absorbed.set(node.id, parent.id);
      }
    }
  }

  const resolveParent = (parentId: string | null): string | null => {
    let current = parentId;
    const seen = new Set<string>();
    while (current !== null && absorbed.has(current) && !seen.has(current)) {
      seen.add(current);
      current = absorbed.get(current) ?? null;
    }
    return current;
  };

  const spans: TraceSpan[] = [];
  for (const node of nodes) {
    if (absorbed.has(node.id)) continue;

    if (node.kind === "model_request") {
      const response = responseByRequest.get(node.id);
      const reqData = asDict(node.data);
      const resData = response === undefined ? {} : asDict(response.data);
      const mergedData = { ...reqData, ...resData };
      const address = asString(resData["address"]) || asString(reqData["address"]) || null;
      const usage = response === undefined ? usageOfData(reqData) : (usageOfData(resData) ?? usageOfData(reqData));
      const cost = (response === undefined ? null : costOf(response)) ?? costOf(node);
      const fail = (response === undefined ? null : failureOf(response)) ?? failureOf(node);
      const provenance = [...node.provenance, ...(response?.provenance ?? []).filter((p) => !node.provenance.some((q) => q.kind === p.kind && q.id === p.id))];
      const stepValue = typeof mergedData["step"] === "number" ? mergedData["step"] : null;
      const messageId = asString(resData["messageId"]) || null;
      const promptDigest = asString(resData["promptDigest"]) || null;
      const text = asString(resData["text"]);
      const reasoning = asString(resData["reasoning"]);
      const requestedTools = Array.isArray(resData["requestedTools"]) ? resData["requestedTools"] : [];
      spans.push({
        id: node.id,
        parentId: resolveParent(node.parentId),
        kind: TraceSpanKind.Model,
        rawKind: response === undefined ? "model_request" : "model_call",
        sessionId: node.sessionId,
        turnId: node.turnId,
        label: spanLabelOf("model_request", node.title, mergedData),
        subtitle: response === undefined ? node.title : response.title,
        modelAddress: address,
        toolName: null,
        messageId,
        promptDigest,
        step: stepValue,
        at: node.at,
        endedAt: response?.endedAt ?? response?.at ?? node.endedAt,
        durationMs: response?.durationMs ?? node.durationMs,
        firstTokenMs: asNullableMs(resData["firstTokenMs"]),
        slotWaitMs: asNullableMs(resData["slotWaitMs"]),
        usage,
        costUsd: cost,
        failure: fail,
        input: {
          step: reqData["step"] ?? null,
          purpose: reqData["purpose"] ?? "turn",
          address,
          messages: reqData["messages"] ?? null,
          tools: reqData["tools"] ?? [],
          ...(reqData["composition"] === undefined || reqData["composition"] === null ? {} : { composition: reqData["composition"] }),
        },
        output: response === undefined ? undefined : (text !== "" ? text : requestedTools.length > 0 ? { toolCalls: requestedTools, stopReason: resData["stopReason"] ?? null } : resData),
        text,
        reasoning,
        nodes: response === undefined ? [node] : [node, response],
        provenance,
        data: mergedData,
      });
      continue;
    }

    if (node.kind === "tool_call") {
      const result = resultByCall.get(node.id);
      const callData = asDict(node.data);
      const resData = result === undefined ? {} : asDict(result.data);
      const mergedData = { ...callData, ...resData };
      const toolName = asString(callData["tool"]) || asString(callData["name"]) || null;
      const fail = (result === undefined ? null : failureOf(result)) ?? failureOf(node);
      const provenance = [...node.provenance, ...(result?.provenance ?? []).filter((p) => !node.provenance.some((q) => q.kind === p.kind && q.id === p.id))];
      spans.push({
        id: node.id,
        parentId: resolveParent(node.parentId),
        kind: TraceSpanKind.Tool,
        rawKind: "tool_call",
        sessionId: node.sessionId,
        turnId: node.turnId,
        label: toolName ?? node.title,
        subtitle: result === undefined ? node.title : result.title,
        modelAddress: null,
        toolName,
        messageId: asString(callData["sourceMessageId"]) || null,
        promptDigest: null,
        step: null,
        at: node.at,
        endedAt: result?.endedAt ?? result?.at ?? node.endedAt,
        durationMs: result?.durationMs ?? node.durationMs,
        firstTokenMs: null,
        slotWaitMs: null,
        usage: null,
        costUsd: costOf(node),
        failure: fail,
        input: callData["input"],
        output: resData["output"],
        text: "",
        reasoning: "",
        nodes: result === undefined ? [node] : [node, result],
        provenance,
        data: mergedData,
      });
      continue;
    }

    const data = asDict(node.data);
    const kind = spanKindOf(node.kind);
    const address = asString(data["address"]) || asString(data["model"]) || null;
    const toolName = asString(data["tool"]) || asString(data["name"]) || null;
    const text = asString(data["text"]);
    const reasoning = asString(data["reasoning"]);
    spans.push({
      id: node.id,
      parentId: resolveParent(node.parentId),
      kind,
      rawKind: node.kind,
      sessionId: node.sessionId,
      turnId: node.turnId,
      label: spanLabelOf(node.kind, node.title, data),
      subtitle: node.title,
      modelAddress: kind === TraceSpanKind.Model || kind === TraceSpanKind.Turn ? address : null,
      toolName: kind === TraceSpanKind.Tool || kind === TraceSpanKind.Approval ? toolName : null,
      messageId: asString(data["messageId"]) || null,
      promptDigest: asString(data["promptDigest"]) || null,
      step: typeof data["step"] === "number" ? data["step"] : null,
      at: node.at,
      endedAt: node.endedAt,
      durationMs: node.durationMs,
      firstTokenMs: asNullableMs(data["firstTokenMs"]),
      slotWaitMs: asNullableMs(data["slotWaitMs"]),
      usage: usageOfData(data),
      costUsd: costOf(node),
      failure: failureOf(node),
      input: data["input"],
      output: data["output"] ?? data["result"] ?? undefined,
      text,
      reasoning,
      nodes: [node],
      provenance: node.provenance,
      data,
    });
  }

  return spans;
}

export type SpanTreeNode = TreeNode<TraceSpan>;

export function buildSpanTree(spans: readonly TraceSpan[]): SpanTreeNode[] {
  const byId = new Map(spans.map((span) => [span.id, { node: span, children: [] as SpanTreeNode[] }]));
  const roots: SpanTreeNode[] = [];
  for (const entry of byId.values()) {
    const parent = entry.node.parentId === null ? undefined : byId.get(entry.node.parentId);
    (parent === undefined ? roots : parent.children).push(entry);
  }
  const sort = (level: SpanTreeNode[]): void => {
    level.sort((a, b) => a.node.at.localeCompare(b.node.at));
    level.forEach((entry) => sort(entry.children));
  };
  sort(roots);
  return roots;
}

export type VisibleSpanRow = {
  readonly span: TraceSpan;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
  readonly matched: boolean;
};

export function spanMatchesQuery(span: TraceSpan, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  const haystacks = [
    span.label,
    span.subtitle,
    span.rawKind,
    span.modelAddress ?? "",
    span.toolName ?? "",
    span.text,
    span.failure ?? "",
    span.input === undefined ? "" : show(span.input),
    span.output === undefined ? "" : show(span.output),
  ];
  return haystacks.some((part) => part.toLowerCase().includes(needle));
}

export function flattenVisibleSpans(
  forest: readonly SpanTreeNode[],
  collapsedIds: ReadonlySet<string>,
  query: string,
): VisibleSpanRow[] {
  const filtering = query.trim() !== "";
  const keepCache = new Map<string, boolean>();
  const matchCache = new Map<string, boolean>();

  const shouldKeep = (entry: SpanTreeNode): boolean => {
    const cached = keepCache.get(entry.node.id);
    if (cached !== undefined) return cached;
    const own = spanMatchesQuery(entry.node, query);
    matchCache.set(entry.node.id, own);
    const childKept = entry.children.some(shouldKeep);
    const kept = !filtering || own || childKept;
    keepCache.set(entry.node.id, kept);
    return kept;
  };

  const rows: VisibleSpanRow[] = [];
  const walk = (entries: readonly SpanTreeNode[], depth: number): void => {
    for (const entry of entries) {
      if (!shouldKeep(entry)) continue;
      const visibleChildren = entry.children.filter(shouldKeep);
      const hasChildren = visibleChildren.length > 0;
      const expanded = filtering ? true : !collapsedIds.has(entry.node.id);
      rows.push({
        span: entry.node,
        depth,
        hasChildren,
        expanded,
        matched: filtering && (matchCache.get(entry.node.id) ?? false),
      });
      if (hasChildren && expanded) {
        walk(visibleChildren, depth + 1);
      }
    }
  };
  walk(forest, 0);
  return rows;
}

export type TimelineBar = {
  readonly offsetPct: number;
  readonly widthPct: number;
};

export function timelineBars(rows: readonly VisibleSpanRow[]): ReadonlyMap<string, TimelineBar> {
  const stamps: number[] = [];
  for (const { span } of rows) {
    const start = Date.parse(span.at);
    if (Number.isFinite(start)) {
      stamps.push(start);
      if (span.durationMs !== null && span.durationMs > 0) {
        stamps.push(start + span.durationMs);
      } else if (span.endedAt !== null) {
        const end = Date.parse(span.endedAt);
        if (Number.isFinite(end)) stamps.push(end);
      }
    }
  }
  const bars = new Map<string, TimelineBar>();
  if (stamps.length === 0) return bars;
  const min = Math.min(...stamps);
  const max = Math.max(...stamps);
  const windowMs = Math.max(1, max - min);
  for (const { span } of rows) {
    const start = Date.parse(span.at);
    if (!Number.isFinite(start)) continue;
    const end = span.durationMs !== null && span.durationMs >= 0
      ? start + span.durationMs
      : span.endedAt !== null && Number.isFinite(Date.parse(span.endedAt))
        ? Date.parse(span.endedAt)
        : start;
    const offsetPct = Math.min(99, Math.max(0, ((start - min) / windowMs) * 100));
    const rawWidth = ((Math.max(start, end) - start) / windowMs) * 100;
    const widthPct = Math.min(100 - offsetPct, Math.max(1, rawWidth));
    bars.set(span.id, { offsetPct, widthPct });
  }
  return bars;
}

export function formatDurationSeconds(durationMs: number | null): string | null {
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs < 0) return null;
  if (durationMs < 1000) return `${(durationMs / 1000).toFixed(2)}s`;
  return `${(durationMs / 1000).toFixed(2)}s`;
}

export function formatDurationPrecise(durationMs: number | null): string {
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs < 0) return "-";
  return `${(durationMs / 1000).toFixed(3)}s`;
}

export function formatExactCount(count: number | null | undefined): string {
  if (count === null || count === undefined || !Number.isFinite(count)) return "-";
  return count.toLocaleString("en-US");
}

export { buildTree };

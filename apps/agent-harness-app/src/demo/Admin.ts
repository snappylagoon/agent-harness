import { WireErrorCode, attentionTier, delegateState as subagentState, diffDocuments } from "@agent-harness/client-sdk";
import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";
import type { WireTurnState } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { OPERATIONS } from "@agent-harness/core/OperationContracts";
import { EMBEDDING_MAX_DIMENSIONS, EmbeddingSetStatus } from "@agent-harness/protocol/EmbeddingChange";

import type { DemoTurn } from "./Backend";
import { DEMO_PROMPT_DIGEST, DEMO_PROMPT_DIGEST_AFTER_TOOL, DEMO_CACHED_TOKENS, DEMO_CALL_COST, DEMO_COMPACTION_TRIGGER, DEMO_INPUT_TOKENS, DEMO_OUTPUT_TOKENS, demoCache, demoComposition, demoInputCost, demoOutputCost } from "./Composition";
import { money } from "./Context";
import type { DemoContext } from "./Context";
import type { DemoFiles } from "./Files";
import { DEMO_MAX_FILE_BYTES } from "./Files";
import type { DemoOperations } from "./Operations";
import { DEMO_PROMPT_ID } from "../lib/Wire";


/** The one embedding model of the demo: `models.list` offers it with the `embeddings` output. */
/** The calls a demo turn causes beside its own: free local recall, memory and embedding models. */
function demoOtherCalls(turnId: string, endedAt: string) {
  const after = new Date(Date.parse(endedAt) + 2000).toISOString();
  const before = new Date(Date.parse(endedAt) - DEMO_TURN_MS).toISOString();
  return [
    { messageId: `${turnId}-recall`, purpose: OPERATIONS["memory.recall"].id, category: "context" as const, part: "memory_recall" as const, kind: "rerank" as const, model: "rerank", inputTokens: 40, at: before, latencyMs: 90 },
    { messageId: `${turnId}-memory`, purpose: OPERATIONS["memory.extract"].id, category: "memory" as const, part: null, kind: "chat" as const, model: "local", inputTokens: 120, at: after, latencyMs: 400 },
    { messageId: `${turnId}-embed`, purpose: "embedding_message", category: "embeddings" as const, part: "messages" as const, kind: "embedding" as const, model: "embed", inputTokens: 30, at: after, latencyMs: null },
  ];
}

function demoFreeLines(turnId: string, endedAt: string) {
  return demoOtherCalls(turnId, endedAt).map((call) => {
    const line = { calls: 1, unpricedCalls: 0, inputTokens: call.inputTokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: "0" };
    return { category: call.category, ...line, parts: call.part === null ? [] : [{ part: call.part, ...line }] };
  });
}

export const demoWorkspacePath = (sessionId: string): string => String.raw`C:\Demo\Agent Harness` + "\\" + sessionId;

export const DEMO_EMBEDDING_ADDRESS = "demo:embed";

type Dict = Record<string, unknown>;

export const DEMO_PRICES: Readonly<Record<string, { prompt: string; completion: string; inputCacheRead?: string }>> = {
  "demo:fast": { prompt: "0.000001", completion: "0.000005", inputCacheRead: "0.0000001" },
  "demo:careful": { prompt: "0.000005", completion: "0.000025" },
};

const getPath = (source: unknown, path: string): unknown => {
  let at: unknown = source;
  for (const part of path.split(".")) {
    if (typeof at !== "object" || at === null || !(part in at)) {
      return undefined;
    }
    at = (at as Dict)[part];
  }
  return at;
};

const merge = (base: Dict, patch: Dict): Dict => {
  const out: Dict = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const current = out[key];
    out[key] = typeof value === "object" && value !== null && !Array.isArray(value) && typeof current === "object" && current !== null && !Array.isArray(current) ? merge(current as Dict, value as Dict) : value;
  }
  return out;
};

/** The invented length of a demo turn, and the argument sizes of the extra demo tool calls. */
const DEMO_TURN_MS = 800;
const DEMO_SECOND_CALL_BYTES = 24;
const DEMO_THIRD_CALL_BYTES = 48;
const AUTO_APPROVE = "agent.approvals.autoApprove";
const AUTO_ORDER = ["", "read", "write", "delete"];

const leaves = (source: Dict, prefix = ""): string[] =>
  Object.entries(source).flatMap(([key, value]) => (typeof value === "object" && value !== null && !Array.isArray(value) ? leaves(value as Dict, `${prefix}${key}.`) : [`${prefix}${key}`]));

const diffLayers = (before: Dict, after: Dict, from: number, to: number): Dict => {
  const flat = (source: Dict): Dict => Object.fromEntries(leaves(source).map((path) => [path, getPath(source, path)]));
  const diff = diffDocuments(flat(before), flat(after));
  return {
    from,
    to,
    identical: diff.identical,
    changes: diff.changes,
    text: diff.text.map((entry) => ({ path: entry.path, hunks: entry.hunks.map((hunk) => ({ oldStart: hunk.old_start, oldLines: hunk.old_lines, newStart: hunk.new_start, newLines: hunk.new_lines, lines: hunk.lines })) })),
  };
};

const setPath = (target: Dict, path: string, value: unknown): void => {
  const parts = path.split(".");
  let at = target;
  for (const part of parts.slice(0, -1)) {
    at = (typeof at[part] === "object" && at[part] !== null ? at[part] : (at[part] = {})) as Dict;
  }
  at[parts[parts.length - 1]!] = value;
};

const without = (source: Dict, path: string): Dict => {
  const [head, ...rest] = path.split(".");
  const out: Dict = { ...source };
  if (rest.length === 0) {
    delete out[head!];
    return out;
  }
  const child = typeof out[head!] === "object" && out[head!] !== null ? without(out[head!] as Dict, rest.join(".")) : undefined;
  if (child === undefined || Object.keys(child).length === 0) {
    delete out[head!];
  } else {
    out[head!] = child;
  }
  return out;
};

const CODE_DEFAULTS: Readonly<Dict> = {
  "agent.generation.text.model": "demo:fast",
  "agent.budget.maxSteps": 12,
  "agent.budget.maxOutputTokens": 4096,
  "files.maxBytes": DEMO_MAX_FILE_BYTES,
  "files.maxPerSession": 20,
  "memory.autoRecord": true,
  "operations.memory.options.labels.mode": "create",
  "assignment.review": "off",
};
const FILE_VALUES: Readonly<Dict> = { "agent.budget.maxSteps": 20 };
const HOST_KEYS: Readonly<Record<string, unknown>> = { embedding: "none", tenant: "demo", storage: "memory", worker: "in-process" };

type TypeSettings = { sessionType: string; version: number; config: Dict; runtime: { graph: string; harness?: string | null } | null; createdAt: string; createdBy: string | null };

export function createAdmin(context: DemoContext, files: DemoFiles, operations: DemoOperations): Script {
  const turnsOf = (sessionId?: string): DemoTurn[] => [...context.turns.values()].filter((turn) => turn.ended && (sessionId === undefined || turn.sessionId === sessionId));
  const cost = (turns: DemoTurn[]): string | null => (turns.length === 0 ? null : money(turns.length * 0.0004));

  const types = [
    { code: "chat", name: "Chat", description: "A person talks to the assistant", active: true },
    { code: "research", name: "Research", description: "Long, tool-heavy runs", active: true },
  ];
  const settings = new Map<string, TypeSettings[]>([
    ["chat", [{ sessionType: "chat", version: 1, config: { agent: { budget: { maxOutputTokens: 2048 } } }, runtime: { graph: "default" }, createdAt: context.now(), createdBy: "setup" }]],
  ]);
  const operatorOnly = (): void => {
    if (!context.operator) {
      throw fail("token_scope_forbidden", "This needs the config:admin scope");
    }
  };
  let embedding: { model: string; dimensions: number | null; chosen: boolean; reembedding: number } = { model: "none", dimensions: null, chosen: false, reembedding: 0 };
  const embeddingView = (): Dict => ({
    model: embedding.model,
    dimensions: embedding.dimensions,
    chosen: embedding.chosen,
    maxDimensions: EMBEDDING_MAX_DIMENSIONS,
    change: { state: embedding.chosen ? "applied" : "idle", reason: null },
    progress: embedding.model === "none" ? null : { pending: embedding.reembedding, givenUp: 0, embedded: 12 - embedding.reembedding, total: 12 },
  });
  const ownSettings = new Map<string, { sessionId: string; version: number; config: Dict; createdAt: string; createdBy: string | null }[]>();
  const typeLayer = (): Dict => settings.get("chat")?.at(-1)?.config ?? {};
  const ownVersion = (sessionId: string, version: number | undefined) => {
    const versions = ownSettings.get(sessionId) ?? [];
    if (version === undefined) {
      return versions.at(-1);
    }
    const found = versions.find((entry) => entry.version === version);
    if (found === undefined && version !== 0) {
      throw fail("settings_version_not_found", `No version ${version}`);
    }
    return found;
  };
  const sessionView = (sessionId: string, version?: number): Dict => {
    context.sessionOf(sessionId);
    const own = ownVersion(sessionId, version);
    const below: Dict = {};
    const sources: Record<string, string> = {};
    const lay = (source: string, config: Dict): void => {
      for (const path of leaves(config)) {
        setPath(below, path, getPath(config, path));
        sources[path] = source;
      }
    };
    for (const [path, value] of Object.entries(CODE_DEFAULTS)) {
      setPath(below, path, value);
      sources[path] = "code";
    }
    lay("type", typeLayer());
    const inherited = structuredClone(below) as Dict;
    lay("session", ownSettings.get(sessionId)?.at(-1)?.config ?? {});
    return { sessionId, sessionType: "chat", version: own?.version ?? 0, config: own?.config ?? {}, typeVersion: settings.get("chat")?.at(-1)?.version ?? null, effective: below, inherited, sources, canWiden: context.operator, createdAt: own?.createdAt ?? null, createdBy: own?.createdBy ?? null };
  };
  context.labelsMode = (sessionId) => String(getPath(sessionView(sessionId)["effective"], "operations.memory.options.labels.mode") ?? "create");
  const typeOf = (code: string) => {
    const found = types.find((type) => type.code === code);
    if (found === undefined) {
      throw fail("session_type_not_found", `No session type ${code}`);
    }
    return found;
  };

  const updateOwn = (params: { sessionId: string; config?: unknown; replace?: boolean; unset?: unknown; expectedVersion?: number }): { settings: Dict; changed: boolean } => {
    context.sessionOf(params.sessionId);
    const versions = ownSettings.get(params.sessionId) ?? [];
    const latest = versions.at(-1);
    if (params.expectedVersion !== undefined && params.expectedVersion !== (latest?.version ?? 0)) {
      throw fail("settings_version_conflict", `The latest version is ${latest?.version ?? 0}`);
    }
    let config = params.replace === true ? ((params.config ?? {}) as Dict) : merge(latest?.config ?? {}, (params.config ?? {}) as Dict);
    for (const path of (params.unset ?? []) as string[]) {
      config = without(config, path);
    }
    const typed = getPath(typeLayer(), AUTO_APPROVE);
    const asked = getPath(config, AUTO_APPROVE);
    if (!context.operator && typeof asked === "string" && AUTO_ORDER.indexOf(asked) > Math.max(AUTO_ORDER.indexOf(typeof typed === "string" ? typed : ""), 0)) {
      throw fail("session_settings_forbidden", `${AUTO_APPROVE} would make this session more permissive than its type: only an operator may`);
    }
    if (JSON.stringify(latest?.config ?? {}) === JSON.stringify(config)) {
      return { settings: sessionView(params.sessionId), changed: false };
    }
    ownSettings.set(params.sessionId, [...versions, { sessionId: params.sessionId, version: (latest?.version ?? 0) + 1, config, createdAt: context.now(), createdBy: "demo-user" }]);
    return { settings: sessionView(params.sessionId), changed: true };
  };

  const statedChild = (session: ReturnType<typeof context.sessionOf>) => {
        const own = context.timelineTurns(session.id, session.activeTimelineId);
        const latest = own.at(-1) ?? null;
        const ended = own.filter((turn) => turn.ended);
        return {
          ...context.sessionView(session),
          turnState: latest === null ? null : latest.state,
          model: latest?.model ?? session.labels.model ?? null,
          turnCount: own.length,
          totalTokens: own.reduce((sum, turn) => sum + (turn.scripted?.tokens ?? (turn.ended ? 160 : 0)), 0),
          costUsd: ended.length === 0 ? null : (ended.length * 0.0004).toFixed(4),
          startedAt: latest === null ? null : latest.createdAt,
          endedAt: latest === null ? null : latest.endedAt,
          childCount: [...context.sessions.values()].filter((one) => one.parentSessionId === session.id).length,
          pendingApprovals: own.filter((turn) => turn.askId !== null && !turn.ended).length,
        };
  };

  const seenAt = new Map<string, string>();

  return {
    "sessions.mark_seen": (params) => {
      const session = context.sessionOf(params.sessionId);
      const viewedAt = context.now();
      seenAt.set(session.id, viewedAt);
      return { sessionId: session.id, viewedAt };
    },
    "sessions.attention": (params) => {
      const now = context.now();
      const items = [...context.sessions.values()]
        .filter((session) => session.state === "active")
        .filter((session) => params.projectId === undefined || context.sessionsOfProject?.(params.projectId).has(session.id) === true)
        .filter((session) => params.noProject !== true || context.isProjectBound?.(session.id) !== true)
        .filter((session) => params.topLevel !== true || session.parentSessionId === null || session.parentSessionId === undefined)
        .map((session) => {
          const stated = statedChild(session);
          const lastActivityAt = stated.endedAt ?? stated.startedAt ?? session.updatedAt;
          const tier = attentionTier({ turnState: stated.turnState as WireTurnState | null, pendingApprovals: stated.pendingApprovals, endedAt: stated.endedAt ?? null, viewedAt: seenAt.get(session.id) ?? null, lastActivityAt, restored: false, now });
          return { sessionId: session.id, tier, stampedAt: now, lastActivityAt, restored: false };
        });
      return { items };
    },
    "sessions.children": (params) => {
      context.sessionOf(params.sessionId);
      const items = [...context.sessions.values()].filter((session) => session.parentSessionId === params.sessionId).map(statedChild);
      return { items, nextCursor: null };
    },
    "sessions.subagents": (params) => {
      const withDescendants = (rootId: string): Set<string> => {
        const ids = new Set([rootId]);
        for (let grew = true; grew; ) {
          grew = false;
          for (const session of context.sessions.values()) {
            if (session.parentSessionId && ids.has(session.parentSessionId) && !ids.has(session.id)) {
              ids.add(session.id);
              grew = true;
            }
          }
        }
        return ids;
      };
      if ((params.sessionId === undefined) === (params.projectId === undefined)) {
        throw new Error("give exactly one of session_id and project_id");
      }
      const chats = params.sessionId === undefined ? context.sessionsOfProject?.(params.projectId as string) ?? new Set<string>() : withDescendants(context.sessionOf(params.sessionId).id);
      const items = [...context.sessions.values()]
        .filter((session) => session.parentSessionId !== null && session.parentSessionId !== undefined && chats.has(session.parentSessionId))
        .map((session) => {
          const parent = context.sessionOf(session.parentSessionId as string);
          const first = context.timelineTurns(session.id, session.activeTimelineId)[0];
          const stated = statedChild(session);
          const viewedAt = seenAt.get(session.id) ?? null;
          const own = context.timelineTurns(session.id, session.activeTimelineId);
          const now = context.now();
          const { state, cause } = subagentState({
            turnState: stated.turnState as WireTurnState | null,
            pendingApprovals: stated.pendingApprovals,
            endedAt: stated.endedAt ?? null,
            viewedAt,
            lastEventAt: stated.endedAt ?? own.at(-1)?.createdAt ?? null,
            now,
          });
          return { ...stated, agentState: state, agentStateCause: cause, viewedAt, task: (first?.userText ?? session.title ?? "").split("\n").find((line) => line.trim() !== "")?.slice(0, 200) ?? "", parentTitle: parent.title ?? null };
        });
      return { items, nextCursor: null };
    },
    "sessions.summaries.list": (params) => {
      const session = context.sessionOf(params.sessionId);
      const timelineId = params.timelineId ?? session.activeTimelineId;
      const list = context.timelineTurns(session.id, timelineId).filter((turn) => turn.ended);
      if (list.length < 2) {
        return { items: [] };
      }
      const through = list[list.length - 1]!;
      return {
        items: [
          {
            id: `${session.id}-summary-1`,
            sessionId: session.id,
            timelineId,
            throughTurnId: through.id,
            revision: 1,
            trigger: "tokens",
            content: `The person and the assistant talked about: ${list.map((turn) => turn.userText.slice(0, 40)).join("; ")}.`,
            producedBy: "demo",
            tokenCount: 30,
            replacedTokenCount: list.length * 160,
            turnsCovered: list.length,
            createdAt: context.now(),
          },
        ],
      };
    },
    "sessions.context.measure": (params) => {
      const session = context.sessionOf(params.sessionId);
      const timelineId = params.timelineId ?? session.activeTimelineId;
      const turns = context.timelineTurns(session.id, timelineId).filter((turn) => turn.ended);
      const last = turns[turns.length - 1];
      if (last === undefined) {
        return { timelineId, source: "transcript", turnId: null, messageId: null, model: null, totalTokens: 0, reported: false, compactionTrigger: null, estimatedTokens: 0, outputTokens: null, inputCostUsd: null, outputCostUsd: null, components: [], windowTokens: null, route: null, harnessSessionId: null, notRecorded: ["system", "skill", "tool_definition"], byKind: { system: { tokens: 0 }, user: { tokens: 0 }, assistant: { tokens: 0 }, toolCall: { tokens: 0 }, toolResult: { tokens: 0 }, toolDefinitions: { tokens: 0 } }, byServer: [] };
      }
      const { components, estimated } = demoComposition(turns);
      const by = (...kinds: string[]): { tokens: number } => ({ tokens: components.filter((part) => kinds.includes(part.kind)).reduce((total, part) => total + part.tokens, 0) });
      const byKind = { system: by("system", "skill", "instructions"), user: by("user", "file", "memory"), assistant: by("assistant"), toolCall: by("tool_call"), toolResult: by("tool_result"), toolDefinitions: by("tool_definition") };
      const servers = new Map<string | null, { tools: number; tokens: number }>();
      for (const part of components.filter((one) => one.kind === "tool_definition")) {
        const cut = (part.name ?? "").indexOf("___");
        const server = cut > 0 ? part.name!.slice(0, cut) : null;
        const row = servers.get(server) ?? { tools: 0, tokens: 0 };
        servers.set(server, { tools: row.tools + 1, tokens: row.tokens + part.tokens });
      }
      const byServer = [...servers].map(([server, row]) => ({ server, ...row, costUsd: null })).sort((x, y) => y.tokens - x.tokens);
      return { timelineId, source: "last_request", turnId: last.id, messageId: last.answerMessageId, model: "demo:fast", totalTokens: DEMO_INPUT_TOKENS, reported: true, estimatedTokens: estimated, outputTokens: DEMO_OUTPUT_TOKENS, inputCostUsd: demoInputCost, outputCostUsd: demoOutputCost, components: [...components].sort((x, y) => y.tokens - x.tokens), windowTokens: null, compactionTrigger: DEMO_COMPACTION_TRIGGER, route: null, harnessSessionId: null, notRecorded: [], byKind, byServer };
    },
    "sessions.inspect": (params) => {
      const freeCall = (messageId: string, purpose: string, model: string, inputTokens: number, at: string, latencyMs: number | null) => ({
        messageId, purpose, model, provider: "demo", calls: 1, unpricedCalls: 0, inputTokens, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, costUsd: "0", at, latencyMs,
      });
      const session = context.sessionOf(params.sessionId);
      const timelineId = params.timelineId ?? session.activeTimelineId;
      const turns = context.timelineTurns(session.id, timelineId).filter((turn) => turn.ended);
      const inspected = turns.map((turn) => {
        const { components } = demoComposition(context.timelineTurns(session.id, timelineId).filter((other) => other.ended && other.depth <= turn.depth));
        const begin = Date.parse(turn.createdAt);
        const finish = Date.parse(turn.endedAt ?? turn.createdAt);
        const at = finish > begin ? new Date(finish).toISOString() : new Date(begin + DEMO_TURN_MS).toISOString();
        const span = Date.parse(at) - begin;
        const iso = (fraction: number): string => new Date(begin + Math.round(span * fraction)).toISOString();
        const first = {
          step: 1,
          messageId: turn.answerMessageId ?? `${turn.id}-call`,
          purpose: "turn",
          at: iso(0.3),
          model: "demo:fast",
          provider: "demo",
          stopReason: turn.tool === null ? "end_turn" : "tool_use",
          latencyMs: turn.tool === null ? DEMO_TURN_MS : Math.round(span * 0.3),
          inputTokens: DEMO_INPUT_TOKENS,
          ...demoCache(turn.depth),
          outputTokens: DEMO_OUTPUT_TOKENS,
          costUsd: money(DEMO_CALL_COST),
          components,
          promptDigest: DEMO_PROMPT_DIGEST,
          // A tool turn makes two tool calls in step 1, then answers in step 2 with one more call.
          calls: turn.tool === null ? [] : [
            { toolName: turn.tool.name, startedAt: iso(0.3), endedAt: iso(0.5), outcome: "ok" as const, argumentBytes: JSON.stringify(turn.tool.input).length },
            { toolName: "read_file", startedAt: iso(0.3), endedAt: iso(0.6), outcome: "ok" as const, argumentBytes: DEMO_SECOND_CALL_BYTES },
          ],
        };
        const second = {
          ...first,
          step: 2,
          messageId: `${turn.id}-call-2`,
          at: iso(0.9),
          stopReason: "end_turn",
          latencyMs: Math.round(span * 0.2),
          ...demoCache(Math.max(turn.depth, 2)),
          promptDigest: DEMO_PROMPT_DIGEST_AFTER_TOOL,
          calls: [{ toolName: "write_note", startedAt: iso(0.85), endedAt: iso(0.95), outcome: "ok" as const, argumentBytes: DEMO_THIRD_CALL_BYTES }],
        };
        const stepsOfTurn = turn.tool === null ? [first] : [first, second];
        const otherCalls = demoOtherCalls(turn.id, at).map((call) => ({ ...freeCall(call.messageId, call.purpose, call.model, call.inputTokens, call.at, call.latencyMs), category: call.category, part: call.part, kind: call.kind }));
        const line = { calls: stepsOfTurn.length, unpricedCalls: 0, inputTokens: stepsOfTurn.length * DEMO_INPUT_TOKENS, outputTokens: stepsOfTurn.length * DEMO_OUTPUT_TOKENS, cacheReadTokens: stepsOfTurn.reduce((total, step) => total + step.cacheReadTokens, 0), cacheWriteTokens: stepsOfTurn.reduce((total, step) => total + step.cacheWriteTokens, 0), costUsd: money(stepsOfTurn.length * DEMO_CALL_COST) };
        return {
          totalCostUsd: line.costUsd,
          unpricedCalls: 0,
          breakdown: [{ category: "model" as const, ...line, parts: [] }, ...demoFreeLines(turn.id, at)],
          otherCalls,
          id: turn.id,
          state: turn.state,
          model: "demo:fast",
          startedAt: turn.createdAt,
          endedAt: at,
          durationMs: DEMO_TURN_MS,
          tokens: stepsOfTurn.length * (DEMO_INPUT_TOKENS + DEMO_OUTPUT_TOKENS),
          costUsd: money(stepsOfTurn.length * DEMO_CALL_COST),
          steps: stepsOfTurn,
        };
      });
      const steps = inspected.flatMap((turn) => turn.steps);
      const freeModels = new Map<string, { steps: number; inputTokens: number }>();
      for (const call of inspected.flatMap((turn) => turn.otherCalls)) {
        const row = freeModels.get(call.model) ?? { steps: 0, inputTokens: 0 };
        freeModels.set(call.model, { steps: row.steps + 1, inputTokens: row.inputTokens + call.inputTokens });
      }
      const tools = new Map<string, { calls: number; argumentBytes: number }>();
      for (const call of steps.flatMap((step) => step.calls)) {
        const row = tools.get(call.toolName) ?? { calls: 0, argumentBytes: 0 };
        tools.set(call.toolName, { calls: row.calls + 1, argumentBytes: row.argumentBytes + call.argumentBytes });
      }
      return {
        session: { id: session.id, title: session.title ?? null, agent: session.agentRef, sessionType: session.sessionType ?? "chat", createdAt: session.createdAt, model: steps.length === 0 ? null : "demo:fast" },
        timelineId,
        turns: inspected,
        totals: {
          byModel:
            steps.length === 0
              ? []
              : [{ model: "demo:fast", steps: steps.length, inputTokens: steps.length * DEMO_INPUT_TOKENS, cacheReadTokens: steps.reduce((total, step) => total + step.cacheReadTokens, 0), cacheWriteTokens: steps.reduce((total, step) => total + step.cacheWriteTokens, 0), outputTokens: steps.length * DEMO_OUTPUT_TOKENS, costUsd: money(steps.length * DEMO_CALL_COST), unpricedSteps: 0 }, ...[...freeModels].map(([model, row]) => ({ model, ...row, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, costUsd: "0", unpricedSteps: 0 }))],
          byTool: [...tools].map(([toolName, row]) => ({ toolName, calls: row.calls, errors: 0, argumentBytes: row.argumentBytes })),
        },
      };
    },
    "sessions.prompt_snapshot.get": (params) => {
      context.sessionOf(params.sessionId);
      if (params.digest !== DEMO_PROMPT_DIGEST) {
        throw fail("prompt_snapshot_not_found", `no prompt snapshot ${params.digest}`);
      }
      return {
        digest: DEMO_PROMPT_DIGEST,
        systemParts: [
          { kind: "system", name: "system", text: "You are the demo assistant. Answer briefly." },
          { kind: "skill", name: "house-style", text: "Write short sentences." },
        ],
        tools: [{ name: "write_note", description: "Write a note to the session's folder", parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }],
        createdAt: context.now(),
      };
    },
    "sessions.workspace.get": (params) => ({ path: demoWorkspacePath(context.sessionOf(params.sessionId).id), exists: turnsOf(params.sessionId).length > 0 }),
    "sessions.project.get": () => ({ project: null, workspace: null, writer: null }),
    "sessions.export": (params) => {
      const session = context.sessionOf(params.sessionId);
      const extension = params.format === "json" ? ".json" : ".md";
      const given = params.name?.trim();
      if (given !== undefined && given !== "" && (!/^[A-Za-z0-9][A-Za-z0-9._ -]{0,99}$/.test(given) || given.includes("..") || /[. ]$/.test(given))) {
        throw fail("invalid_export_name", "the name is a plain file name: letters, digits, dots, spaces, - and _, with no folder part");
      }
      const name = given === undefined || given === "" ? `export-${context.now().slice(0, 10)}-${session.id.replaceAll("-", "").slice(0, 8)}${extension}` : given.toLowerCase().endsWith(extension) ? given : `${given}${extension}`;
      return { path: String.raw`C:\Demo\Agent Harness` + "\\" + session.id + "\\" + name, bytes: 1500 + turnsOf(session.id).length * 600, format: params.format ?? "markdown" };
    },
    "sessions.usage": (params) => {
      context.sessionOf(params.sessionId);
      const turns = turnsOf(params.sessionId);
      const n = turns.length;
      return { turns: n, tokens: n * (DEMO_INPUT_TOKENS + DEMO_OUTPUT_TOKENS), inputTokens: n * DEMO_INPUT_TOKENS, outputTokens: n * DEMO_OUTPUT_TOKENS, cacheReadTokens: Math.max(n - 1, 0) * DEMO_CACHED_TOKENS, cacheWriteTokens: n > 0 ? DEMO_CACHED_TOKENS : 0, costUsd: cost(turns), unpricedTurns: 0 };
    },
    "turns.calls": (params) => {
      const turn = context.turns.get(params.turnId);
      if (turn === undefined || turn.sessionId !== params.sessionId) {
        throw fail("turn_not_found", `no turn ${params.turnId} in this session`);
      }
      if (!turn.ended) {
        return { turnId: turn.id, items: [], totalCostUsd: "0", unpricedCalls: 0, breakdown: [] };
      }
      const { components, estimated } = demoComposition(context.timelineTurns(turn.sessionId, turn.timelineId).filter((other) => other.ended && other.depth <= turn.depth));
      const line = { calls: 1, unpricedCalls: 0, inputTokens: DEMO_INPUT_TOKENS, outputTokens: DEMO_OUTPUT_TOKENS, ...demoCache(turn.depth), costUsd: money(DEMO_CALL_COST) };
      return {
        turnId: turn.id,
        totalCostUsd: money(DEMO_CALL_COST),
        unpricedCalls: 0,
        breakdown: [{ category: "model" as const, ...line, parts: [] }, ...demoFreeLines(turn.id, turn.endedAt ?? turn.createdAt)],
        items: [
          {
            category: "model" as const,
            part: null,
            messageId: turn.answerMessageId ?? `${turn.id}-call`,
            purpose: "turn",
            step: 1,
            model: "fast",
            provider: "demo",
            node: "generate",
            inputTokens: DEMO_INPUT_TOKENS,
            outputTokens: DEMO_OUTPUT_TOKENS,
            ...demoCache(turn.depth),
            costUsd: money(DEMO_CALL_COST),
            priced: true,
            at: turn.endedAt ?? turn.createdAt,
            context: { reported: true, requestTokens: DEMO_INPUT_TOKENS, estimatedTokens: estimated, inputCostUsd: demoInputCost, outputCostUsd: demoOutputCost, components },
          },
        ],
      };
    },
    "usage.report": (params) => {
      if (params.groupBy === "aspect" || params.groupBy === "operation") {
        const rows = new Map<string, { sessions: Set<string>; turns: number; inputTokens: number; outputTokens: number; costUsd: number }>();
        for (const run of operations.all()) {
          const key = params.groupBy === "aspect" ? run.aspect : `${run.aspect}.${run.operation}`;
          const row = rows.get(key) ?? { sessions: new Set<string>(), turns: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
          row.sessions.add(run.sessionId);
          row.turns += run.attemptCount;
          row.inputTokens += run.usage.promptTokens;
          row.outputTokens += run.usage.completionTokens;
          row.costUsd += Number(run.costUsd ?? 0);
          rows.set(key, row);
        }
        return { rows: [...rows].map(([key, row]) => ({ key, sessions: row.sessions.size, turns: row.turns, inputTokens: row.inputTokens, outputTokens: row.outputTokens, costUsd: row.turns === 0 ? null : money(row.costUsd), unpricedTurns: 0 })) };
      }
      const since = params.startedFrom === undefined ? null : Date.parse(params.startedFrom);
      const until = params.startedTo === undefined ? null : Date.parse(params.startedTo);
      const keyOf = (turn: DemoTurn): string | null => {
        const session = context.sessionOf(turn.sessionId);
        switch (params.groupBy ?? "none") {
          case "owner":
            return "demo-user";
          case "agent":
            return session.agentRef;
          case "type":
            return "chat";
          case "trigger":
            return "manual";
          case "source":
            return "demo";
          case "label":
            return session.labels[params.labelKey ?? ""] ?? null;
          default:
            return null;
        }
      };
      const groups = new Map<string | null, DemoTurn[]>();
      for (const turn of turnsOf()) {
        const at = Date.parse(turn.createdAt);
        const session = context.sessionOf(turn.sessionId);
        if ((since !== null && at < since) || (until !== null && at >= until) || (params.agentRef !== undefined && session.agentRef !== params.agentRef)) {
          continue;
        }
        const key = keyOf(turn);
        groups.set(key, [...(groups.get(key) ?? []), turn]);
      }
      const rows = [...groups.entries()].map(([key, turns]) => ({
        key,
        sessions: new Set(turns.map((turn) => turn.sessionId)).size,
        turns: turns.length,
        inputTokens: turns.length * DEMO_INPUT_TOKENS,
        outputTokens: turns.length * DEMO_OUTPUT_TOKENS,
        costUsd: cost(turns),
        unpricedTurns: 0,
      }));
      return { rows };
    },
    "usage.active": () => {
      const open = [...context.turns.values()].filter((turn) => !turn.ended);
      const byState: Dict = {};
      for (const turn of open) {
        byState[turn.state] = (Number(byState[turn.state]) || 0) + 1;
      }
      return { byState, total: open.length };
    },
    "config.describe": () => ({
      storage: "memory",
      concurrentUnits: true,
      embedding: "none",
      tenant: "demo",
      files: "memory",
      extractors: "default",
      ...(context.operator ? { seams: { models: "plugin-models", files: "memory", trace: "memory" } } : {}),
      loops: ["agent-harness"],
    }),
    "config.keys": () => ({ keys: Object.keys(CODE_DEFAULTS), hostKeys: Object.keys(HOST_KEYS) }),
    "config.explain": (params) => {
      const session = params.sessionId === undefined ? undefined : ownSettings.get(params.sessionId)?.at(-1);
      if (params.sessionId !== undefined) {
        context.sessionOf(params.sessionId);
      }
      const key = params.key;
      if (key in HOST_KEYS) {
        return { key, value: HOST_KEYS[key], layer: "file", origin: "plugins file", offered: [{ layer: "file", origin: "plugins file", value: HOST_KEYS[key], applied: true }] };
      }
      if (!(key in CODE_DEFAULTS)) {
        throw fail(WireErrorCode.UnknownSetting, `No setting ${key}`);
      }
      const offered: { layer: string; origin: string; value: unknown; applied: boolean }[] = [{ layer: "code", origin: "built-in default", value: CODE_DEFAULTS[key], applied: false }];
      if (key in FILE_VALUES) {
        offered.push({ layer: "file", origin: "config/plugins.yaml", value: FILE_VALUES[key], applied: false });
      }
      const latest = settings.get(params.sessionType ?? "chat")?.at(-1);
      const stored = latest === undefined ? undefined : getPath(latest.config, key.replace(/^agent\./, "agent."));
      if (stored !== undefined && latest !== undefined) {
        offered.push({ layer: "type", origin: `session type ${latest.sessionType}, version ${latest.version}`, value: stored, applied: false });
      }
      const own = session === undefined ? undefined : getPath(session.config, key);
      if (own !== undefined && session !== undefined) {
        offered.push({ layer: "session", origin: `session ${session.sessionId}, version ${session.version}`, value: own, applied: false });
      }
      const asked = params.call === undefined ? undefined : (getPath(params.call, key) ?? getPath(params.call, key.replace(/^agent\./, "")));
      if (asked !== undefined) {
        offered.push({ layer: "call", origin: "this call", value: asked, applied: false });
      }
      const winner = offered[offered.length - 1]!;
      winner.applied = true;
      return { key, value: winner.value, layer: winner.layer, origin: winner.origin, offered };
    },
    "embedding.get": () => {
      operatorOnly();
      return embeddingView();
    },
    "embedding.set": (params) => {
      operatorOnly();
      if (params.model !== "none" && params.model !== DEMO_EMBEDDING_ADDRESS) {
        throw fail(AiErrorCode.UnknownEmbeddingModel, `"${params.model}" is not an embedding model of the catalogue`);
      }
      if ((params.dimensions ?? 0) > EMBEDDING_MAX_DIMENSIONS) {
        throw fail(AiErrorCode.EmbeddingDimensionsTooLarge, `vectors of ${params.dimensions} dimensions are too large`);
      }
      if (params.model === embedding.model) {
        return { status: EmbeddingSetStatus.Unchanged, queued: 0, embedding: embeddingView() };
      }
      if (params.model !== "none" && !params.confirm) {
        return { status: EmbeddingSetStatus.NeedsConfirm, queued: 0, embedding: embeddingView() };
      }
      embedding = { model: params.model, dimensions: params.model === "none" ? null : (params.dimensions ?? 1024), chosen: true, reembedding: params.model === "none" ? 0 : 12 };
      return { status: EmbeddingSetStatus.Applied, queued: embedding.reembedding, embedding: embeddingView() };
    },
    "config.doctor": () => {
      operatorOnly();
      const byState = files.states();
      return {
        seams: [
          { key: "models", provider: "plugin-models", required: true },
          { key: "files", provider: "memory", required: false },
        ],
        missing: [],
        embedding: { mode: embedding.model === "none" ? "none" : "model", model: embedding.model === "none" ? null : embedding.model, dimensions: embedding.dimensions, judge: null },
        storage: { kind: "memory", concurrentUnits: true },
        files: { kind: "memory", limits: { maxBytes: DEMO_MAX_FILE_BYTES, maxPerSession: 20 }, ingest: { extractors: "default", byState, failures: [] }, collectorEverySeconds: null },
        models: { count: 2, unpriced: 0 },
        prompts: [{ id: DEMO_PROMPT_ID, source: "builtin", origin: "core", settingIn: null }],
        warnings: ["plugin pi is experimental and not part of the supported set", "no embedding model is set: search runs in keyword and pattern modes only"],
      };
    },
    "memory.admin.embeddings.status": () => {
      operatorOnly();
      const kind = { pending: 0, givenUp: 0, embedded: 0, byModel: {} };
      return { pending: 0, givenUp: 0, byModel: {}, kinds: { memoryFact: kind, edge: kind, turnSummary: kind, fileUnit: kind } };
    },
    "sessions.settings.get": (params) => ({ settings: sessionView(params.sessionId, params.version) }),
    "sessions.settings.versions": (params) => {
      context.sessionOf(params.sessionId);
      return { items: [...(ownSettings.get(params.sessionId) ?? [])].reverse() };
    },
    "sessions.settings.diff": (params) => {
      context.sessionOf(params.sessionId);
      const to = params.to ?? ownSettings.get(params.sessionId)?.at(-1)?.version ?? 0;
      const from = params.from ?? Math.max(to - 1, 0);
      return diffLayers(ownVersion(params.sessionId, from)?.config ?? {}, ownVersion(params.sessionId, to)?.config ?? {}, from, to);
    },
    "sessions.settings.restore": (params) => {
      const old = ownVersion(params.sessionId, params.version);
      if (old === undefined) {
        throw fail("settings_version_not_found", `No version ${params.version}`);
      }
      return updateOwn({ sessionId: params.sessionId, config: old.config, replace: true, expectedVersion: params.expectedVersion });
    },
    "sessions.settings.update": (params) => updateOwn(params),
    "session_types.list": () => ({ items: types }),
    "session_types.get": (params) => ({ sessionType: typeOf(params.code) }),
    "session_types.settings.get": (params) => {
      typeOf(params.code);
      const versions = settings.get(params.code) ?? [];
      const found = params.version === undefined ? versions.at(-1) : versions.find((entry) => entry.version === params.version);
      if (found === undefined && params.version !== undefined) {
        throw fail("settings_version_not_found", `No version ${params.version}`);
      }
      return { settings: found ?? null };
    },
    "session_types.settings.versions": (params) => {
      typeOf(params.code);
      return { items: [...(settings.get(params.code) ?? [])].reverse() };
    },
    "session_types.settings.diff": (params) => {
      typeOf(params.code);
      const versions = settings.get(params.code) ?? [];
      const at = (version: number): TypeSettings | undefined => {
        const found = versions.find((entry) => entry.version === version);
        if (found === undefined && version !== 0) {
          throw fail("settings_version_not_found", `No version ${version}`);
        }
        return found;
      };
      const to = params.to ?? versions.at(-1)?.version ?? 0;
      const from = params.from ?? Math.max(to - 1, 0);
      const withRuntime = (layer: TypeSettings | undefined): Dict => ({ ...(layer?.config ?? {}), ...(layer?.runtime === null || layer === undefined ? {} : { runtime: layer.runtime }) });
      return diffLayers(withRuntime(at(from)), withRuntime(at(to)), from, to);
    },
    "session_types.settings.restore": (params) => {
      operatorOnly();
      typeOf(params.code);
      const versions = settings.get(params.code) ?? [];
      const latest = versions.at(-1);
      const old = versions.find((entry) => entry.version === params.version);
      if (old === undefined) {
        throw fail("settings_version_not_found", `No version ${params.version}`);
      }
      if (params.expectedVersion !== undefined && params.expectedVersion !== (latest?.version ?? 0)) {
        throw fail("settings_version_conflict", `The latest version is ${latest?.version ?? 0}`);
      }
      if (latest !== undefined && JSON.stringify({ config: latest.config, runtime: latest.runtime }) === JSON.stringify({ config: old.config, runtime: old.runtime })) {
        return { settings: latest, changed: false };
      }
      const next: TypeSettings = { sessionType: params.code, version: (latest?.version ?? 0) + 1, config: old.config, runtime: old.runtime, createdAt: context.now(), createdBy: "demo-user" };
      settings.set(params.code, [...versions, next]);
      return { settings: next, changed: true };
    },
    "session_types.settings.update": (params) => {
      operatorOnly();
      typeOf(params.code);
      const versions = settings.get(params.code) ?? [];
      const latest = versions.at(-1);
      if (params.expectedVersion !== undefined && params.expectedVersion !== (latest?.version ?? 0)) {
        throw fail("settings_version_conflict", `The latest version is ${latest?.version ?? 0}`);
      }
      const config = params.replace === true ? ((params.config ?? {}) as Dict) : merge(latest?.config ?? {}, (params.config ?? {}) as Dict);
      if (latest !== undefined && JSON.stringify(latest.config) === JSON.stringify(config)) {
        return { settings: latest, changed: false };
      }
      const next: TypeSettings = { sessionType: params.code, version: (latest?.version ?? 0) + 1, config, runtime: params.runtime ?? latest?.runtime ?? null, createdAt: context.now(), createdBy: "demo-user" };
      settings.set(params.code, [...versions, next]);
      return { settings: next, changed: true };
    },
  };
}

import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import type { DemoTurn } from "./Backend";
import type { DemoContext } from "./Context";
import { FeedKind } from "../feed/Kinds";
import { demoSeparatorTitle } from "./Separators";


type Node = {
  id: string;
  kind: string;
  parentId: string | null;
  sessionId: string;
  turnId: string | null;
  at: string;
  endedAt: string | null;
  durationMs: number | null;
  title: string;
  data: Record<string, unknown>;
  provenance: { kind: string; registry: string; id: string; plugin: string; version: string }[];
};

const served = (kind: string, registry: string, id: string, plugin: string) => [{ kind, registry, id, plugin, version: "demo" }];

export function createTraces(context: DemoContext): Script {
  const turnOf = (sessionId: string, turnId: string): DemoTurn => {
    const turn = context.turns.get(turnId);
    if (turn === undefined || turn.sessionId !== sessionId) {
      throw fail("turn_not_found", `No turn ${turnId}`);
    }
    return turn;
  };

  const nodesOfTurn = (turn: DemoTurn, parentId: string): Node[] => {
    const base = { sessionId: turn.sessionId, turnId: turn.id };
    const at = turn.createdAt;
    const ended = turn.endedAt;
    const durationMs = ended === null ? null : Math.max(200, Date.parse(ended) - Date.parse(at));
    const turnNode: Node = {
      ...base,
      id: `turn:${turn.id}`,
      kind: "turn",
      parentId,
      at,
      endedAt: ended,
      durationMs,
      title: `Turn ${turn.depth}`,
      data: {
        state: turn.state,
        steps: turn.ended ? (turn.tool === null ? 1 : 2) : 0,
        toolCalls: turn.tool === null ? 0 : 1,
        inputTokens: turn.ended ? 120 : 0,
        outputTokens: turn.ended ? 40 : 0,
        usage: { inputTokens: turn.ended ? 120 : 0, outputTokens: turn.ended ? 40 : 0, cacheReadTokens: turn.ended ? 48 : 0, cacheWriteTokens: turn.ended ? 24 : 0 },
        costUsd: turn.ended ? "0.0004" : null,
        model: "demo:fast",
      },
      provenance: served("harness", "harnesses", "agent-harness", "plugin-harnesses"),
    };
    const out: Node[] = [turnNode];
    turn.separators.forEach((separator, index) => {
      out.push({ ...base, id: `separator:${turn.id}:${index}`, kind: "separator", parentId: turnNode.id, at, endedAt: null, durationMs: null, title: demoSeparatorTitle(separator), data: { ...separator }, provenance: [] });
    });
    const reqId = `model:${turn.id}:request`;
    out.push({ ...base, id: reqId, kind: "model_request", parentId: turnNode.id, at, endedAt: at, durationMs: 0, title: "Model request", data: { step: 1, purpose: "turn", address: "demo:fast", messages: turn.tool === null ? 1 : 2, tools: turn.tool === null ? [] : [turn.tool.name] }, provenance: served("provider", "providers", "demo", "plugin-providers") });
    if (turn.tool !== null) {
      const call = turn.tool;
      const callDuration = durationMs === null ? null : Math.max(40, Math.round(durationMs * 0.35));
      out.push({ ...base, id: `call:${call.callId}`, kind: "tool_call", parentId: turnNode.id, at, endedAt: ended, durationMs: callDuration, title: `Tool call: ${call.name}`, data: { tool: call.name, name: call.name, input: call.input, state: call.state, callId: call.callId, toolUseId: call.toolUseId }, provenance: served("tool", "tools", call.name, "plugin-tools") });
      if (call.name === "write_note") {
        out.push({ ...base, id: `approval:${call.callId}`, kind: "approval", parentId: `call:${call.callId}`, at, endedAt: ended, durationMs: 15, title: `Approval for ${call.name}`, data: { tool: call.name, askId: `approve:${call.toolUseId}`, approved: call.state !== "denied", decision: call.state === "denied" ? "denied" : "approved" }, provenance: served("approval", "approvals", "person", "plugin-tools") });
      }
      if (call.output !== null) {
        out.push({ ...base, id: `result:${call.callId}`, kind: "tool_result", parentId: `call:${call.callId}`, at, endedAt: ended, durationMs: callDuration, title: `Result of ${call.name}`, data: { state: call.state, output: call.output, isError: call.state === "failed" || call.state === "denied" }, provenance: served("tool", "tools", call.name, "plugin-tools") });
      }
    }
    if (turn.ended) {
      const modelDuration = durationMs === null ? 120 : Math.max(60, Math.round(durationMs * 0.6));
      out.push({
        ...base,
        id: `model:${turn.id}:response`,
        kind: "model_response",
        parentId: reqId,
        at: ended ?? at,
        endedAt: ended,
        durationMs: modelDuration,
        title: "Model response",
        data: {
          step: 1,
          purpose: "turn",
          address: "demo:fast",
          stopReason: "end_turn",
          text: turn.answerText,
          firstTokenMs: 32,
          slotWaitMs: 0,
          inputTokens: 120,
          outputTokens: 40,
          usage: { inputTokens: 120, outputTokens: 40, cacheReadTokens: 48, cacheWriteTokens: 24, reasoningTokens: 12, cacheHitRate: 48 / 192 },
          costUsd: "0.0004",
          ...(turn.answerMessageId === null ? {} : { messageId: turn.answerMessageId }),
        },
        provenance: served("provider", "providers", "demo", "plugin-providers"),
      });
    }
    return out;
  };

  return {
    "traces.turn.get": (params) => {
      const turn = turnOf(params.sessionId, params.turnId);
      return {
        turnId: turn.id,
        spans: [{ id: `${turn.id}-span-1`, attempt: 1, format: "ndjson", eventCount: turn.feed.length, sizeBytes: JSON.stringify(turn.feed).length, startedAt: turn.createdAt, endedAt: turn.endedAt, complete: turn.ended }],
      };
    },
    "traces.turn.read": (params) => {
      const turn = turnOf(params.sessionId, params.turnId);
      return turn.feed.filter((line) => params.includeDeltas !== false || line.e.kind !== FeedKind.modelDelta);
    },
    "traces.session.build": (params) => {
      const root = context.sessionOf(params.sessionId);
      const family: typeof root[] = [];
      const visit = (id: string): void => {
        const session = context.sessionOf(id);
        family.push(session);
        for (const child of context.sessions.values()) {
          if (child.parentSessionId === id) {
            visit(child.id);
          }
        }
      };
      visit(root.id);
      const nodes: Node[] = family.flatMap((session) => {
        const turns = context.timelineTurns(session.id, session.activeTimelineId);
        const endedTurns = turns.filter((turn) => turn.ended);
        const totalIn = endedTurns.length * 120;
        const totalOut = endedTurns.length * 40;
        const totalRead = endedTurns.length * 48;
        const totalWrite = endedTurns.length * 24;
        const totalDuration = endedTurns.reduce((sum, turn) => sum + (turn.endedAt === null ? 0 : Math.max(200, Date.parse(turn.endedAt) - Date.parse(turn.createdAt))), 0);
        const sessionNode: Node = {
          id: `session:${session.id}`,
          kind: "session",
          parentId: session.parentSessionId === null ? null : `session:${session.parentSessionId}`,
          sessionId: session.id,
          turnId: null,
          at: session.createdAt,
          endedAt: endedTurns.length === 0 ? null : (endedTurns[endedTurns.length - 1]?.endedAt ?? null),
          durationMs: endedTurns.length === 0 ? null : totalDuration,
          title: session.title ?? "Untitled session",
          data: {
            title: session.title,
            agentRef: session.agentRef,
            labels: session.labels,
            usage: { inputTokens: totalIn, outputTokens: totalOut, cacheReadTokens: totalRead, cacheWriteTokens: totalWrite },
            costUsd: endedTurns.length === 0 ? null : (endedTurns.length * 0.0004).toFixed(4),
          },
          provenance: served("agent", "agents", session.agentRef, "plugin-agent"),
        };
        return [sessionNode, ...turns.flatMap((turn) => nodesOfTurn(turn, sessionNode.id))];
      });
      return { sessionId: root.id, nodes, sessions: family.map((session) => ({ id: session.id, parentSessionId: session.parentSessionId, agentRef: session.agentRef, sessionType: "chat" })), problems: [] };
    },
  };
}

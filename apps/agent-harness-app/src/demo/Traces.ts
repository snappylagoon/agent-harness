import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import type { DemoTurn } from "./Backend";
import type { DemoContext } from "./Context";
import { FeedKind } from "../feed/Kinds";
import { demoSeparatorTitle } from "./Separators";

// Traces in the demo world: the lines of a turn are its feed (what the trace writer would store), the spans are one per turn, and the
// session's explanation is built from the stored turns: a node per session, turn, model call, tool call, result and approval, each with
// the plugin that served it.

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
    const turnNode: Node = {
      ...base,
      id: `turn:${turn.id}`,
      kind: "turn",
      parentId,
      at,
      endedAt: ended,
      durationMs: ended === null ? null : Math.max(0, Date.parse(ended) - Date.parse(at)),
      title: `Turn ${turn.depth}`,
      data: { state: turn.state, inputTokens: turn.ended ? 120 : 0, outputTokens: turn.ended ? 40 : 0, costUsd: turn.ended ? "0.0004" : null },
      provenance: served("harness", "harnesses", "agent-harness", "plugin-harnesses"),
    };
    const out: Node[] = [turnNode];
    turn.separators.forEach((separator, index) => {
      out.push({ ...base, id: `separator:${turn.id}:${index}`, kind: "separator", parentId: turnNode.id, at, endedAt: null, durationMs: null, title: demoSeparatorTitle(separator), data: { ...separator }, provenance: [] });
    });
    out.push({ ...base, id: `model:${turn.id}:request`, kind: "model_request", parentId: turnNode.id, at, endedAt: at, durationMs: 0, title: "Model request", data: { address: "demo:fast", messages: turn.tool === null ? 1 : 2 }, provenance: served("provider", "providers", "demo", "plugin-providers") });
    if (turn.tool !== null) {
      const call = turn.tool;
      out.push({ ...base, id: `call:${call.callId}`, kind: "tool_call", parentId: turnNode.id, at, endedAt: ended, durationMs: null, title: `Tool call: ${call.name}`, data: { name: call.name, input: call.input, state: call.state }, provenance: served("tool", "tools", call.name, "plugin-tools") });
      if (call.name === "write_note") {
        out.push({ ...base, id: `approval:${call.callId}`, kind: "approval", parentId: `call:${call.callId}`, at, endedAt: ended, durationMs: null, title: `Approval for ${call.name}`, data: { askId: `approve:${call.toolUseId}`, approved: call.state !== "denied" }, provenance: served("approval", "approvals", "person", "plugin-tools") });
      }
      if (call.output !== null) {
        out.push({ ...base, id: `result:${call.callId}`, kind: "tool_result", parentId: `call:${call.callId}`, at, endedAt: ended, durationMs: null, title: `Result of ${call.name}`, data: { output: call.output }, provenance: served("tool", "tools", call.name, "plugin-tools") });
      }
    }
    if (turn.ended) {
      out.push({ ...base, id: `model:${turn.id}:response`, kind: "model_response", parentId: turnNode.id, at: ended ?? at, endedAt: ended, durationMs: 0, title: "Model response", data: { address: "demo:fast", text: turn.answerText, inputTokens: 120, outputTokens: 40, costUsd: "0.0004" }, provenance: served("provider", "providers", "demo", "plugin-providers") });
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
        const sessionNode: Node = {
          id: `session:${session.id}`,
          kind: "session",
          parentId: session.parentSessionId === null ? null : `session:${session.parentSessionId}`,
          sessionId: session.id,
          turnId: null,
          at: session.createdAt,
          endedAt: null,
          durationMs: null,
          title: session.title ?? "Untitled session",
          data: { agentRef: session.agentRef },
          provenance: served("agent", "agents", session.agentRef, "plugin-agent"),
        };
        const turns = context.timelineTurns(session.id, session.activeTimelineId);
        return [sessionNode, ...turns.flatMap((turn) => nodesOfTurn(turn, sessionNode.id))];
      });
      return { sessionId: root.id, nodes, sessions: family.map((session) => ({ id: session.id, parentSessionId: session.parentSessionId, agentRef: session.agentRef, sessionType: "chat" })), problems: [] };
    },
  };
}

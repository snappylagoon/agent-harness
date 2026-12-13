import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import type { DemoContext } from "./Context";

// The binding of the demo world's sessions to its agents (docs/AGENTS.md, "Binding"): `sessions.agent.get`, `bind`, `unbind`, `history`, and the
// `agent` of `sessions.create`. The catalogue is the one `agents.get` answers (`Agents.ts`), asked through its handler, so the two never differ. Like
// the host: a rebind ends the active row and adds the next (the rows are the history), a turn in flight refuses it, and an agent that names what the
// world lacks (`missing`) is refused `agent_unresolved` with the list.

type Binding = {
  id: string;
  sessionId: string;
  agentId: string;
  agentRevision: string;
  role: "primary";
  definitionSnapshot: Record<string, unknown>;
  boundAt: string;
  boundBy: string;
  endedAt: string | null;
};

type Found = { readonly id: string; readonly revision: string; readonly definition: Record<string, unknown> };

export type DemoSessionAgents = {
  readonly script: Script;
  active(sessionId: string): Binding | null;
  /** The catalogue agent `agentId`, or the refusal bind gives (`agent_not_found`, `agent_unresolved`). Called before a session is made. */
  resolve(agentId: string): Found;
  /** Add the binding of a new session to `found`. */
  add(sessionId: string, found: Found): void;
};

export function createSessionAgents(context: DemoContext, catalogue: Script): DemoSessionAgents {
  const rows = new Map<string, Binding[]>();
  const rowsOf = (sessionId: string): Binding[] => {
    context.sessionOf(sessionId);
    return rows.get(sessionId) ?? [];
  };
  const active = (sessionId: string): Binding | null => rowsOf(sessionId).find((row) => row.endedAt === null) ?? null;
  const inFlight = (sessionId: string): boolean => [...context.turns.values()].some((turn) => turn.sessionId === sessionId && !turn.ended);

  const resolve = (agentId: string): Found => {
    const get = catalogue["agents.get"];
    const answer = (typeof get === "function" ? (get as unknown as (params: unknown) => unknown)({ agentId }) : null) as { agent: { id: string; revision: string; definition: Record<string, unknown>; missing: { skills: string[]; mcp: string[]; tools: string[] } } };
    const { agent } = answer;
    const { skills, mcp, tools } = agent.missing;
    if (skills.length + mcp.length + tools.length > 0) {
      const parts = [...(skills.length > 0 ? [`skills ${skills.join(", ")}`] : []), ...(mcp.length > 0 ? [`MCP servers ${mcp.join(", ")}`] : []), ...(tools.length > 0 ? [`tools ${tools.join(", ")}`] : [])];
      throw fail("agent_unresolved", `agent '${agentId}' needs what this host does not have: ${parts.join("; ")}`);
    }
    return { id: agent.id, revision: agent.revision, definition: agent.definition };
  };

  const add = (sessionId: string, found: Found): Binding => {
    const stamp = context.now();
    const binding: Binding = {
      id: context.nextId("binding"),
      sessionId,
      agentId: found.id,
      agentRevision: found.revision,
      role: "primary",
      definitionSnapshot: { definition: found.definition, instructions: String(found.definition["instructions"] ?? ""), skills: [] },
      boundAt: stamp,
      boundBy: "demo",
      endedAt: null,
    };
    rows.set(sessionId, [...(rows.get(sessionId) ?? []), binding]);
    return binding;
  };

  const end = (binding: Binding): void => {
    binding.endedAt = context.now();
  };

  const script: Script = {
    "sessions.agent.get": (params) => ({ binding: active(params["sessionId"] as string) }),
    "sessions.agent.history": (params) => ({ items: [...rowsOf(params["sessionId"] as string)].reverse() }),
    "sessions.agent.bind": (params) => {
      const sessionId = params["sessionId"] as string;
      const before = active(sessionId);
      if (inFlight(sessionId)) {
        throw fail("turn_in_flight", "A turn of this session is still running or waiting: change its agent when it ends");
      }
      const found = resolve(params["agent"] as string);
      if (before !== null) {
        end(before);
      }
      return { binding: add(sessionId, found), previous: before };
    },
    "sessions.agent.unbind": (params) => {
      const sessionId = params["sessionId"] as string;
      const before = active(sessionId);
      if (inFlight(sessionId)) {
        throw fail("turn_in_flight", "A turn of this session is still running or waiting: change its agent when it ends");
      }
      if (before === null) {
        return { unbound: false, previous: null };
      }
      end(before);
      return { unbound: true, previous: before };
    },
  };
  return { script, resolve, active, add: (sessionId, found) => void add(sessionId, found) };
}

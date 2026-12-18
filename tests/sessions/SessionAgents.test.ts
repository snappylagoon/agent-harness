import { describe, expect, test } from "bun:test";

import { AgentRole, AiCallerSchema, parseAgentYaml } from "@agent-harness/core";
import { browserProfileRevision } from "@agent-harness/core/BrowserProfileRevision";
import type { AgentDefinition } from "@agent-harness/core";
import type { AgentCatalogEntry, AgentMissing, IAgentCatalog } from "@agent-harness/sessions";
import { SessionConfigSchema, SessionTurnState, newBrowserProfile, newSessionAgent, newSessionSettings } from "@agent-harness/sessions/records/index";
import type { SessionAgent, SessionConfig, SessionTypeSettings } from "@agent-harness/sessions/records/index";
import { withLayerPermissions } from "@agent-harness/sessions/Runtime";
import { agentLayerOf, effectiveSessionConfig } from "@agent-harness/sessions/SettingsLadder";
import { bindSessionAgent, createSession, getSessionAgent, listSessionAgentHistory, unbindSessionAgent } from "@agent-harness/sessions/services";
import { applySessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { fresh, seedSession, seedTurn } from "../db/support";

// The binding of a session to an agent (docs/AGENTS.md, "Binding"): the service, on whichever backend STORAGE_URL names (the one-active-primary
// index on the three backends is checked in tests/bdd/features/fake/storage_session_agents.feature), and the agent layer of the ladder.

const ann = AiCallerSchema.parse({ id: "ann" });
const cfg = (config: object): SessionConfig => SessionConfigSchema.parse(config);

const definitionOf = (yaml: string): { definition: AgentDefinition; revision: string } => {
  const parsed = parseAgentYaml(yaml);
  if (!parsed.ok) {
    throw new Error(JSON.stringify(parsed.errors));
  }
  return parsed;
};

/** A catalogue of these agents, each with what this "host" lacks. */
function catalogOf(agents: Readonly<Record<string, { yaml: string; missing?: Partial<AgentMissing> }>>): IAgentCatalog {
  return {
    get: (id): AgentCatalogEntry | null => {
      const found = agents[id];
      if (found === undefined) {
        return null;
      }
      const { definition, revision } = definitionOf(found.yaml);
      return { definition, revision, missing: () => ({ skills: [], mcp: [], tools: [], ...found.missing }) };
    },
  };
}

const AGENTS = {
  reviewer: { yaml: "version: 1\nagent: reviewer\ndescription: Reviews\ninstructions: Review.\nmodel: fake:careful\nlimits: { maxSteps: 4 }\n" },
  writer: { yaml: "version: 1\nagent: writer\ndescription: Writes\ninstructions: Write.\n" },
  needy: { yaml: "version: 1\nagent: needy\ndescription: Needs\ninstructions: Need.\nskills: [ghost]\n", missing: { skills: ["ghost"] } },
  profiled: { yaml: "version: 1\nagent: profiled\ndescription: P\ninstructions: Go.\nbrowser_profile: Work sites\n" },
  wide: { yaml: "version: 1\nagent: wide\ndescription: Wide\ninstructions: Wide.\ntools: { enabled: [other_tool] }\n" },
};

async function world() {
  const { uow, clock } = fresh();
  const { session, timeline } = await seedSession(uow);
  const env = createSessionEnv({ uow, clock, agents: null, heartbeatSeconds: 0, agentCatalog: catalogOf(AGENTS) });
  return { uow, clock, session, timeline, env };
}

describe("binding", () => {
  test("a rebinding ends the active row and keeps it: the history is newest first", async () => {
    const w = await world();
    await bindSessionAgent(w.env, { caller: ann, sessionId: w.session.id, agentId: "reviewer" });
    w.clock.advance(60);
    const second = await bindSessionAgent(w.env, { caller: ann, sessionId: w.session.id, agentId: "writer" });
    expect(second.previous).toMatchObject({ agentId: "reviewer" });
    expect((await getSessionAgent(w.env, { caller: ann, sessionId: w.session.id })).binding).toMatchObject({ agentId: "writer", endedAt: null, boundBy: "ann" });
    const history = (await listSessionAgentHistory(w.env, { caller: ann, sessionId: w.session.id })).items;
    expect(history.map((row) => [row.agentId, row.endedAt !== null])).toEqual([["writer", false], ["reviewer", true]]);
    expect(history[1]!.definitionSnapshot.definition.model).toBe("fake:careful");
  });

  test("unbinding ends the row, and a second unbinding says nothing was bound", async () => {
    const w = await world();
    await bindSessionAgent(w.env, { caller: ann, sessionId: w.session.id, agentId: "writer" });
    expect((await unbindSessionAgent(w.env, { caller: ann, sessionId: w.session.id })).unbound).toBe(true);
    expect((await unbindSessionAgent(w.env, { caller: ann, sessionId: w.session.id })).unbound).toBe(false);
    expect((await getSessionAgent(w.env, { caller: ann, sessionId: w.session.id })).binding).toBeNull();
  });

  test.each([
    ["an agent not in the catalogue", "ghost-agent", "agent_not_found", undefined],
    ["an agent that names a skill the host lacks", "needy", "agent_unresolved", { skills: ["ghost"], mcp: [], tools: [] }],
  ])("%s is refused, and nothing is bound", async (_name, agentId, code, detail) => {
    const w = await world();
    const refused = await bindSessionAgent(w.env, { caller: ann, sessionId: w.session.id, agentId }).catch((error: unknown) => error);
    expect(refused).toMatchObject({ code, ...(detail === undefined ? {} : { detail }) });
    expect((await w.uow.sessionAgents.history(w.session.id)).length).toBe(0);
  });

  test("a turn running refuses a rebinding and an unbinding", async () => {
    const w = await world();
    await seedTurn(w.uow, w.session, w.timeline, 1, { state: SessionTurnState.Running });
    await expect(bindSessionAgent(w.env, { caller: ann, sessionId: w.session.id, agentId: "writer" })).rejects.toMatchObject({ code: "turn_in_flight" });
    await expect(unbindSessionAgent(w.env, { caller: ann, sessionId: w.session.id })).rejects.toMatchObject({ code: "turn_in_flight" });
  });

  test("an agent wider than the session's type is refused: it only narrows", async () => {
    const w = await world();
    await applySessionTypeSettings(w.env, { caller: ann, code: "chat", config: { agent: { tools: { enabled: ["only_tool"] } } }, runtime: { graph: "chat", harness: null } });
    await expect(bindSessionAgent(w.env, { caller: ann, sessionId: w.session.id, agentId: "wide" })).rejects.toMatchObject({ code: "session_settings_forbidden" });
  });

  test.each([
    ["the profile's revision", true],
    ["a null revision for a name with no profile", false],
  ])("the snapshot records the browser profile name and %s", async (_name, exists) => {
    const w = await world();
    const record = newBrowserProfile({ id: "work-sites", name: "Work sites", mode: "deny_list", patterns: ["a.example"] });
    if (exists) await w.uow.browserProfiles.put(record);
    const { binding } = await bindSessionAgent(w.env, { caller: ann, sessionId: w.session.id, agentId: "profiled" });
    expect(binding.definitionSnapshot.browserProfile).toEqual({ name: "Work sites", revision: exists ? browserProfileRevision(record) : null });
  });

  test("an agent that names no profile records none", async () => {
    const w = await world();
    const { binding } = await bindSessionAgent(w.env, { caller: ann, sessionId: w.session.id, agentId: "writer" });
    expect(binding.definitionSnapshot.browserProfile).toBeUndefined();
  });

  test("a session made with an agent is bound at once", async () => {
    const w = await world();
    const made = await createSession(w.env, { caller: ann, agentRef: "agent", sessionType: "chat", agent: "writer" });
    expect((await w.uow.sessionAgents.active(made.session.id, AgentRole.Primary))?.agentId).toBe("writer");
  });

  test("a session made with a refused agent is not made", async () => {
    const w = await world();
    await expect(createSession(w.env, { caller: ann, agentRef: "agent", sessionType: "chat", agent: "needy", idempotencyKey: "k" })).rejects.toMatchObject({ code: "agent_unresolved" });
  });
});

describe("the ladder: code default < type < agent < session", () => {
  const typeLayer = (config: object): SessionTypeSettings => ({ sessionType: "chat", version: 1, runtime: null, config: cfg(config), createdAt: null, createdBy: null });
  const bound = (yaml: string): SessionAgent =>
    newSessionAgent({ tenant: "t", sessionId: "s", agentId: "x", agentRevision: "r", definitionSnapshot: { definition: definitionOf(yaml).definition, instructions: "", skills: [] } });
  const reviewer = bound(AGENTS.reviewer.yaml);
  const steps = (maxSteps: number) => ({ agent: { budget: { maxSteps } } });

  test.each([
    ["no binding: the type's own", steps(9), undefined, null, steps(9)],
    ["the agent's model and its narrower limit win over the type's", steps(9), undefined, reviewer, { agent: { budget: { maxSteps: 4 }, generation: { text: { model: "fake:careful" } } } }],
    ["a limit wider than the type's is left out", steps(2), undefined, reviewer, { agent: { budget: { maxSteps: 2 }, generation: { text: { model: "fake:careful" } } } }],
    [
      "the session's own setting wins over the agent's",
      steps(9),
      { agent: { generation: { text: { model: "fake:mine" } } } },
      reviewer,
      { agent: { budget: { maxSteps: 4 }, generation: { text: { model: "fake:mine" } } } },
    ],
  ])("%s", (_name, type, own, binding, expected) => {
    const session = own === undefined ? null : newSessionSettings({ sessionId: "s", version: 1, config: cfg(own) });
    expect(effectiveSessionConfig(typeLayer(type), session, agentLayerOf(binding))).toEqual(cfg(expected));
  });

  test.each([
    ["deny_commands and shell_profile land in the agent permissions", "deny_commands: [\"git push*\"]\nshell_profile: read_only\n", { agent: { permissions: { denyCommands: ["git push*"], shellProfile: "read_only" } } }],
    ["a profile alone", "shell_profile: default\n", { agent: { permissions: { shellProfile: "default" } } }],
  ])("%s", (_name, extra, expected) => {
    const yaml = `version: 1\nagent: guarded\ndescription: G\ninstructions: Go.\n${extra}`;
    expect(effectiveSessionConfig(typeLayer({}), null, agentLayerOf(bound(yaml)))).toEqual(cfg(expected));
  });

  test("a session layer adds a command rule and keeps the agent's rule and profile", () => {
    const yaml = "version: 1\nagent: guarded\ndescription: G\ninstructions: Go.\ndeny_commands: [\"git push*\"]\nshell_profile: read_only\n";
    const own = newSessionSettings({ sessionId: "s", version: 1, config: cfg({ agent: { permissions: { denyCommands: ["rm *"] } } }) });
    const held = effectiveSessionConfig(typeLayer({}), own, agentLayerOf(bound(yaml)));
    const out = withLayerPermissions({ permissions: { denyCommands: ["git push*"], shellProfile: "read_only" } }, held);
    expect([[...(out.permissions?.denyCommands ?? [])].sort(), out.permissions?.shellProfile]).toEqual([["git push*", "rm *"], "read_only"]);
  });

  test("the agent's browser profile is in its layer, and the session's name wins the merged one", () => {
    const yaml = "version: 1\nagent: p\ndescription: P\ninstructions: Go.\nbrowser_profile: Agent-one\n";
    expect(agentLayerOf(bound(yaml))).toEqual(cfg({ agent: { browser: { profile: "Agent-one" } } }));
    const own = newSessionSettings({ sessionId: "s", version: 1, config: cfg({ agent: { browser: { profile: "Mine" } } }) });
    expect(effectiveSessionConfig(typeLayer({ agent: { browser: { profile: "Type-one" } } }), own, agentLayerOf(bound(yaml))).agent?.browser?.profile).toBe("Mine");
    expect(effectiveSessionConfig(typeLayer({ agent: { browser: { profile: "Type-one" } } }), null, agentLayerOf(bound(yaml))).agent?.browser?.profile).toBe("Agent-one");
  });

  test("an agent that sets nothing of the ladder gives no layer", () => {
    expect(agentLayerOf(bound(AGENTS.writer.yaml))).toBeNull();
    expect(agentLayerOf(null)).toBeNull();
  });
});

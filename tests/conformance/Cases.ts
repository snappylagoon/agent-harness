import type { AgentClient } from "@agent-harness/client-sdk/index";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { recordVersion } from "@agent-harness/sessions/services/DocumentVersions";

import { settle } from "./World";
import type { Who, World } from "./World";

// One case per method of the catalogue: the params a person would send (the SDK's spelling), who sends them, and what comes back:
// a result that fits the method's schema, or the coded refusal the case names (a method whose success needs a state the fake host cannot
// make, such as a job or an ask, is proven by its refusal: the binding, the host method and the error code are all on that path).

export type Case = {
  readonly method: string;
  readonly as?: Who;
  /** `client` is the caller's own, for a case that needs a session of its own to change. */
  readonly params: (world: World, client: AgentClient) => Promise<Record<string, unknown>> | Record<string, unknown>;
  /** The code the refusal carries; absent: the call succeeds. */
  readonly error?: string;
  /** `files.attach`: the bytes. */
  readonly body?: Uint8Array;
};

const FAKE = "00000000-0000-4000-8000-000000000000";
/** A collection no plugin declared. */
const PD = { plugin: "no-such-plugin", collection: "notes" };

const freshSession = async (client: AgentClient): Promise<string> => (await client.sessions.create({ title: "fresh" })).session.id;

/** A session with one turn that has ended. */
async function freshTurn(client: AgentClient): Promise<{ sessionId: string; turnId: string }> {
  const sessionId = await freshSession(client);
  const started = await client.turns.start({ sessionId, message: "Hi again" });
  await settle(client, sessionId, started.turn!.id);
  return { sessionId, turnId: started.turn!.id };
}

const freshLabel = (): string => `conformance-${crypto.randomUUID().slice(0, 8)}`;
/** A good command file: only the missing folder refuses it. */
const MADE = "---\nname: made\n---\nDo it.";
/**
 * An agent with two recorded versions, under a key of its own (a case runs over REST and in process: the same content again writes nothing).
 * The world mounts no agents folder, so the history is written by the service itself, into the real store.
 */
async function recordedAgent(world: World, name: string): Promise<{ kind: "agent"; key: string }> {
  const key = `user:conf-${name}`;
  for (const instructions of ["First.", "Second."]) {
    const definition = { version: 1, agent: `conf-${name}`, description: "Recorded", instructions };
    await world.running.host.withEnv((env) =>
      recordVersion({ uow: env.uow, clock: env.clock }, { kind: "agent", key, source: "api", author: "ann", content: { definition, yaml: `agent: conf-${name}
instructions: ${instructions}
`, origin: "user" } }),
    );
  }
  return { kind: "agent", key };
}
/** A fresh session whose own settings layer has two versions (the second sets more than the first). */
async function settingsHistory(client: AgentClient): Promise<string> {
  const sessionId = await freshSession(client);
  await client.sessions.settings.update({ sessionId, config: { agent: { budget: { maxSteps: 25 } } } });
  await client.sessions.settings.update({ sessionId, config: { agent: { budget: { maxSteps: 30 } } } });
  return sessionId;
}
const sid = (world: World): Record<string, unknown> => ({ sessionId: world.ids.session });
const tid = (world: World): Record<string, unknown> => ({ sessionId: world.ids.session, turnId: world.ids.turn });

export const CASES: readonly Case[] = [
  { method: "meta.health", params: () => ({}) },
  { method: "meta.info", params: () => ({}) },
  { method: "meta.whoami", params: () => ({}) },

  { method: "sessions.create", params: () => ({ title: "made" }) },
  { method: "sessions.get", params: sid },
  { method: "sessions.list", params: () => ({ limit: 5 }) },
  { method: "sessions.update", params: (w) => ({ ...sid(w), title: "renamed" }) },
  { method: "sessions.settings.get", params: async (_w, c) => ({ sessionId: await settingsHistory(c), version: 1 }) },
  { method: "sessions.settings.versions", params: async (_w, c) => ({ sessionId: await settingsHistory(c) }) },
  { method: "sessions.settings.diff", params: async (_w, c) => ({ sessionId: await settingsHistory(c), from: 1, to: 2 }) },
  { method: "sessions.settings.restore", params: async (_w, c) => ({ sessionId: await settingsHistory(c), version: 1 }) },
  { method: "sessions.settings.update", params: (w) => ({ ...sid(w), config: { agent: { budget: { maxSteps: 25 } } } }) },
  // no agents plugin in these worlds: nothing is bound, and a bind names an agent that is not in the catalogue
  { method: "sessions.agent.get", params: sid },
  { method: "sessions.agent.history", params: sid },
  { method: "sessions.agent.unbind", params: sid },
  { method: "sessions.agent.bind", params: (w) => ({ ...sid(w), agent: "no-such-agent" }), error: "agent_not_found" },
  { method: "sessions.delete", params: async (_w, c) => ({ sessionId: await freshSession(c) }) },
  { method: "sessions.branch_from_message", params: (w) => ({ ...sid(w), messageId: w.ids.assistantMessage }) },
  {
    method: "sessions.regenerate",
    params: async (_w, c) => {
      const { sessionId, turnId } = await freshTurn(c);
      return { sessionId, turnId };
    },
  },
  {
    method: "sessions.edit_and_regenerate",
    params: async (_w, c) => {
      const { sessionId, turnId } = await freshTurn(c);
      return { sessionId, turnId, message: "Hello, edited" };
    },
  },
  { method: "sessions.children", params: sid },
  { method: "sessions.delegates", params: sid },
  { method: "sessions.attention", params: () => ({}) },
  { method: "sessions.mark_seen", params: sid },
  { method: "sessions.timelines", params: sid },
  { method: "sessions.transcript", params: (w) => ({ ...sid(w), limit: 10 }) },
  { method: "sessions.summaries.list", params: sid },
  { method: "sessions.context.measure", params: sid },
  { method: "sessions.workspace.get", params: sid },
  { method: "sessions.project.get", params: sid },
  { method: "sessions.project.unbind", params: sid },
  { method: "sessions.usage", params: sid },
  // the on-demand actions are proven by the refusal a new session (no turn yet, no file tool in this world) gives: the binding, the host method and the code are on that path
  { method: "sessions.export", params: sid, error: "no_workspace" },
  { method: "sessions.operations.list", params: sid },
  { method: "sessions.operations.get", params: (w) => ({ ...sid(w), runId: FAKE }), error: "operation_run_not_found" },
  { method: "sessions.operations.run", params: async (_w, c) => ({ sessionId: await freshSession(c), operation: OPERATIONS["title.generate"].id }), error: "nothing_to_run" },
  { method: "operations.catalogue", params: () => ({}) },

  { method: "turns.start", params: async (_w, c) => ({ sessionId: await freshSession(c), message: "A fresh question", idempotencyKey: `k-${crypto.randomUUID()}` }) },
  { method: "turns.steer", params: async (_w, c) => ({ sessionId: await freshSession(c), message: "Steer me", mode: "inject" }) },
  { method: "turns.queue.list", params: sid },
  { method: "turns.queue.withdraw", params: (w) => ({ ...sid(w), requestId: FAKE }), error: "request_not_found" },
  { method: "turns.queue.promote", params: (w) => ({ ...sid(w), requestId: FAKE }), error: "request_not_found" },
  { method: "turns.queue.edit.begin", params: (w) => ({ ...sid(w), requestId: FAKE }), error: "request_not_found" },
  { method: "turns.queue.edit.commit", params: (w) => ({ ...sid(w), requestId: FAKE, leaseId: FAKE, message: "Changed" }), error: "request_not_found" },
  { method: "turns.queue.edit.cancel", params: (w) => ({ ...sid(w), requestId: FAKE, leaseId: FAKE }), error: "request_not_found" },
  { method: "commands.list", params: sid },
  { method: "commands.run", params: (w) => ({ ...sid(w), command: "no-such-command" }), error: "command_not_found" },
  { method: "skills.list", params: sid },
  { method: "tools.list", params: sid },
  { method: "tool_groups.list", params: sid },
  { method: "tool_groups.put", params: () => ({ name: "Conformance group", members: ["bash", "browser_*"] }) },
  { method: "tool_groups.delete", params: async (_w, c) => ({ groupId: (await c.toolGroups.put({ name: "To be deleted", members: [] })).group.id }) },
  { method: "browser_profiles.list", params: () => ({}) },
  { method: "browser_profiles.get", params: async (_w, c) => ({ profileId: (await c.browserProfiles.put({ name: "To be read", mode: "deny_list", patterns: ["example.com"] })).profile.id }) },
  { method: "browser_profiles.put", params: () => ({ name: "Conformance profile", mode: "deny_list", patterns: ["example.com", "*.example.org"] }) },
  { method: "browser_profiles.delete", params: async (_w, c) => ({ profileId: (await c.browserProfiles.put({ name: "To be deleted", mode: "allow_list", patterns: [] })).profile.id }) },
  { method: "skills.get", params: () => ({ name: "no-such-skill" }), error: "skill_not_found" },
  { method: "skills.export", params: () => ({ name: "no-such-skill" }), error: "skill_not_found" },
  { method: "skills.put", params: () => ({ name: "Not A Name", skill_md: "x" }), error: "invalid_input" },
  { method: "tools.get", params: () => ({ name: "no_such_tool" }), error: "tool_not_found" },
  { method: "agents.list", params: () => ({}) },
  { method: "agents.get", params: () => ({ agentId: "no-such-agent" }), error: "agent_not_found" },
  { method: "agents.export", params: () => ({ agentId: "no-such-agent" }), error: "agent_not_found" },
  { method: "agents.delete", params: () => ({ agentId: "no-such-agent" }), error: "agent_not_found" },
  { method: "agents.import", params: () => ({ yaml: "agent: Bad Name" }) },
  { method: "agents.save", params: () => ({ definition: { version: 1, agent: "made", description: "d", instructions: "i" } }), error: "agents_not_configured" },
  { method: "versions.keys", params: async (w) => ({ kind: (await recordedAgent(w, "keys")).kind, prefix: "user:conf-keys" }) },
  { method: "versions.list", params: async (w) => await recordedAgent(w, "list") },
  { method: "versions.get", params: async (w) => ({ ...(await recordedAgent(w, "get")), version: "1" }) },
  { method: "versions.diff", params: async (w) => ({ ...(await recordedAgent(w, "diff")), from: "1", to: "2" }) },
  // the world has no agents folder, so the applier refuses at its first step: the binding, the service, the applier and the code are on that path (tests/host/Versions.test.ts restores for real)
  { method: "versions.restore", params: async (w) => ({ ...(await recordedAgent(w, "restore")), version: "1" }), error: "agents_not_configured" },
  { method: "versions.purge", params: async (w) => ({ ...(await recordedAgent(w, "purge")), version: "1" }) },
  // plugin data: the world installs no plugin, so no collection is on the API; the catalogue answers empty and every other method is proven by its coded refusal
  // (tests/api/PluginData.test.ts has the real records)
  { method: "tokens.count", params: () => ({ texts: ["one two three", "four"] }) },
  { method: "plugin_data.openapi", params: () => ({}) },
  { method: "plugin_data.collections", params: () => ({}) },
  { method: "plugin_data.schema", params: () => PD, error: "plugin_data_not_found" },
  { method: "plugin_data.list", params: () => PD, error: "plugin_data_not_found" },
  { method: "plugin_data.query", params: () => PD, error: "plugin_data_not_found" },
  { method: "plugin_data.get", params: () => ({ ...PD, id: "r1" }), error: "plugin_data_not_found" },
  { method: "plugin_data.create", params: () => ({ ...PD, data: { title: "x" } }), error: "plugin_data_not_found" },
  { method: "plugin_data.update", params: () => ({ ...PD, id: "r1", data: { title: "y" } }), error: "plugin_data_not_found" },
  { method: "plugin_data.delete", params: () => ({ ...PD, id: "r1" }), error: "plugin_data_not_found" },
  { method: "plugin_data.batch", params: () => ({ ...PD, ops: [{ op: "create", data: { title: "x" } }] }), error: "plugin_data_not_found" },
  { method: "plugin_data.files.put", params: () => ({ ...PD, id: "r1", field: "doc", name: "a.txt" }), body: new TextEncoder().encode("bytes"), error: "plugin_data_not_found" },
  { method: "plugin_data.files.get", params: () => ({ ...PD, id: "r1", field: "doc" }), error: "plugin_data_not_found" },
  { method: "plugin_data.files.delete", params: () => ({ ...PD, id: "r1", field: "doc" }), error: "plugin_data_not_found" },
  { method: "plugin_data.vector_search", params: () => ({ ...PD, mode: "text", text: "words" }), error: "plugin_data_not_found" },
  { method: "plugin_data.reactions.create", params: () => ({ ...PD, ops: ["create"], action: { kind: "webhook", url: "https://example.com/hook" } }), error: "reaction_invalid" },
  { method: "plugin_data.reactions.list", params: () => PD },
  { method: "plugin_data.reactions.get", params: () => ({ ...PD, id: FAKE }), error: "reaction_not_found" },
  { method: "plugin_data.reactions.delete", params: () => ({ ...PD, id: FAKE }), error: "reaction_not_found" },
  { method: "plugins.list", params: () => ({}) },
  { method: "ui.contributions.list", params: () => ({}) },
  { method: "ui.slots.list", params: () => ({}) },
  // the world sets no UI plugins folder: list is empty, validate checks inline files, the three that write are refused at the folder (tests/host/UiPlugins* prove the rest)
  { method: "ui.plugins.list", params: () => ({}) },
  { method: "ui.plugins.validate", params: () => ({ files: { "ui.plugin.json": "{}" } }) },
  { method: "ui.plugins.install", params: () => ({ files: { "ui.plugin.json": "{}" } }), error: "invalid_input" },
  { method: "ui.plugins.set_status", params: () => ({ id: "none", status: "active" }), error: "invalid_input" },
  { method: "ui.plugins.restore", params: () => ({ id: "none", version: 1 }) },
  { method: "ui.plugins.remove", params: () => ({ id: "none" }), error: "invalid_input" },
  { method: "plugins.set_enabled", params: () => ({ id: "none", enabled: false }), error: "invalid_input" },
  { method: "plugins.reset", params: () => ({ id: "none" }), error: "invalid_input" },
  { method: "plugins.grants.approve", params: () => ({ id: "none", capability: "data:none" }), error: "invalid_input" },
  { method: "plugins.grants.deny", params: () => ({ id: "none", capability: "data:none" }), error: "invalid_input" },
  { method: "plugins.grants.revoke", params: () => ({ id: "none", capability: "data:none" }), error: "invalid_input" },
  { method: "plugins.audit.list", params: () => ({}) },
  { method: "plugins.kill", params: () => ({ id: "none" }), error: "invalid_input" },
  { method: "plugins.kill_all.set", params: () => ({ enabled: false }) },
  { method: "plugins.safe_mode.set", params: () => ({ enabled: false }) },
  // no such project: the binding, the host method and the code are on that path (tests/host/FilesTree.test.ts proves the rest)
  { method: "files.tree", params: () => ({ project_id: "none" }), error: "project_not_found" },
  { method: "files.view", params: () => ({ project_id: "none", path: "/none/a.txt" }), error: "project_not_found" },
  { method: "files.find", params: () => ({ project_id: "none", query: "a" }), error: "project_not_found" },
  // the world keeps no snapshots (no `snapshotsDir`): the list answers `{ off }`, and the others are refused at their first check, the session (tests/host/TurnChanges.test.ts proves the rest)
  { method: "sessions.turn_changes.list", params: sid },
  { method: "sessions.turn_changes.diff", params: () => ({ sessionId: FAKE, turnId: FAKE }), error: "session_not_found" },
  { method: "sessions.turn_changes.undo", params: () => ({ sessionId: FAKE, turnId: FAKE }), error: "session_not_found" },
  { method: "sessions.branch_changes.list", params: sid },
  { method: "sessions.branch_changes.diff", params: () => ({ sessionId: FAKE, path: "a.txt" }), error: "session_not_found" },
  // a session with no folders has no repos; a switch of a folder it does not have is refused `invalid_input` (tests/host/Branches.test.ts proves the rest)
  { method: "sessions.branches.list", params: sid },
  { method: "sessions.branches.switch", params: () => ({ sessionId: FAKE, repo: "none", branch: "main" }), error: "session_not_found" },
  { method: "projects.branches.list", params: () => ({ projectId: FAKE }), error: "project_not_found" },
  { method: "projects.branches.switch", params: () => ({ projectId: FAKE, repo: "none", branch: "main" }), error: "project_not_found" },
  // the world mounts no marketplace row: the binding, the host method, the scope and the code are on that path (the tests of tests/marketplace and tests/host prove the rest)
  { method: "marketplace.list", params: () => ({}), error: "marketplace_not_configured" },
  { method: "marketplace.inspect", params: () => ({ kind: "plugin", ref: "a@b" }), error: "marketplace_not_configured" },
  { method: "marketplace.add", params: () => ({ kind: "marketplace", ref: "acme/none" }), error: "marketplace_not_configured" },
  { method: "marketplace.update", params: () => ({ kind: "marketplace", ref: "none" }), error: "marketplace_not_configured" },
  { method: "marketplace.remove", params: () => ({ kind: "marketplace", ref: "none" }), error: "marketplace_not_configured" },
  { method: "marketplace.upload", params: () => ({ name: "kit.zip" }), body: new TextEncoder().encode("PK"), error: "marketplace_not_configured" },
  { method: "marketplace.set_enabled", params: () => ({ ref: "a@b", enabled: false }), error: "marketplace_not_configured" },
  // community plugins: the world mounts no marketplace row, so the list and the actions answer the same code; the gate needs no marketplace
  { method: "plugins.catalogue.list", params: () => ({}), error: "marketplace_not_configured" },
  { method: "marketplace.community.inspect", params: () => ({ id: "clock" }), error: "marketplace_not_configured" },
  { method: "marketplace.community.install", params: () => ({ id: "clock" }), error: "marketplace_not_configured" },
  { method: "marketplace.community.add_url", params: () => ({ url: "acme/clock" }), error: "marketplace_not_configured" },
  { method: "marketplace.community.update_check", params: () => ({ id: "clock" }), error: "marketplace_not_configured" },
  { method: "marketplace.community.update", params: () => ({ id: "clock" }), error: "marketplace_not_configured" },
  { method: "marketplace.community.uninstall", params: () => ({ id: "clock" }), error: "marketplace_not_configured" },
  { method: "plugins.community_gate.get", params: () => ({}) },
  { method: "plugins.community_gate.set", params: () => ({ gate: "restricted" }) },
  // the fake host mounts no `mcp-servers` plugin: each is proven by its refusal (the binding, the host method and the code are all on that path)
  { method: "mcp.servers.list", params: () => ({}), error: "mcp_not_configured" },
  { method: "mcp.servers.connect", params: () => ({ serverId: "docs", url: "https://mcp.example.com/mcp" }), error: "mcp_not_configured" },
  { method: "mcp.servers.disconnect", params: () => ({ serverId: "docs" }), error: "mcp_not_configured" },
  { method: "mcp.servers.set_loading", params: () => ({ serverId: "docs", loading: "always" }), error: "mcp_not_configured" },
  { method: "mcp.servers.remove", params: () => ({ serverId: "docs" }), error: "mcp_not_configured" },
  { method: "mcp.session_servers.attach", params: () => ({ sessionId: "s1", servers: [{ name: "docs", url: "https://mcp.example.com/mcp" }] }), error: "mcp_not_configured" },
  { method: "mcp.session_servers.detach", params: () => ({ sessionId: "s1" }), error: "mcp_not_configured" },
  // the fake host keeps no list of folders: each is proven by its refusal
  { method: "workspace.folders.list", params: () => ({}), error: "workspace_folders_not_configured" },
  { method: "workspace.folders.add", params: () => ({ path: "/tmp/x", access: "ask" }), error: "workspace_folders_not_configured" },
  { method: "workspace.folders.remove", params: () => ({ path: "/tmp/x" }), error: "workspace_folders_not_configured" },
  // the fake host keeps no folder of prompt overrides: each is proven by its refusal (tests/host/Prompts.test.ts proves the rest)
  { method: "prompts.list", params: () => ({}), error: "prompts_not_configured" },
  { method: "prompts.get", params: () => ({ id: "op_title_generate" }), error: "prompts_not_configured" },
  { method: "prompts.set", params: () => ({ id: "op_title_generate", text: "Title it." }), error: "prompts_not_configured" },
  { method: "prompts.reset", params: () => ({ id: "op_title_generate" }), error: "prompts_not_configured" },
  // the fake host keeps no user layer of the model catalogue: each is proven by its refusal (tests/host/ModelCatalogue.test.ts proves the rest)
  { method: "model_catalogue.read", params: () => ({}), error: "models_not_configured" },
  { method: "model_catalogue.apply", params: () => ({ ops: [{ kind: "model", op: "hide", id: "acme/none" }] }), error: "models_not_configured" },
  { method: "model_catalogue.test", params: () => ({ provider: "none" }), error: "models_not_configured" },
  // the fake host keeps no folder of user commands: the writes are proven by their refusal (tests/host/CommandFiles.test.ts proves the rest)
  { method: "commands.get", params: () => ({ commandId: "no-such-command" }), error: "command_not_found" },
  { method: "commands.export", params: () => ({ commandId: "no-such-command" }), error: "command_not_found" },
  { method: "commands.save", params: () => ({ text: MADE }), error: "commands_not_configured" },
  { method: "commands.delete", params: () => ({ commandId: "made" }), error: "commands_not_configured" },
  { method: "commands.import", params: () => ({ text: MADE, save: true }), error: "commands_not_configured" },
  { method: "turns.get", params: tid },
  { method: "turns.calls", params: tid },
  { method: "turns.list", params: sid },
  { method: "turns.cancel", params: async (_w, c) => freshTurn(c) },
  { method: "turns.answer", params: (w) => ({ ...tid(w), askId: "approve:nothing", approved: true }), error: "not_awaiting" },
  { method: "turns.feedback.get", params: tid },
  { method: "turns.feedback.rate", params: (w) => ({ ...tid(w), rating: 3, surface: "conformance" }) },
  {
    method: "turns.feedback.edit",
    params: async (w, c) => {
      await c.turns.feedback.rate({ ...tid(w), rating: 3, surface: "conformance" } as never);
      return { ...tid(w), rating: 2, comment: "on second thought", surface: "conformance" };
    },
  },
  { method: "turns.feedback.remove", params: (w) => ({ ...tid(w), surface: "conformance" }) },

  { method: "approvals.list", params: sid },
  { method: "approvals.answer", params: (w) => ({ ...sid(w), askId: "approve:nothing", approved: true }), error: "ask_not_found" },
  { method: "approvals.waiting", params: () => ({}) },
  { method: "approvals.inbox", params: () => ({}) },
  { method: "approvals.claim", params: () => ({ approvalId: "apr_nothing" }), error: "ask_not_found" },
  { method: "approvals.release", params: () => ({ approvalId: "apr_nothing" }), error: "ask_not_found" },

  { method: "files.attach", params: async (_w, c) => ({ sessionId: await freshSession(c), name: "again.txt" }), body: new TextEncoder().encode("bytes") },
  { method: "files.list", params: sid },
  { method: "files.get", params: (w) => ({ fileId: w.ids.file }) },
  { method: "files.read", params: (w) => ({ fileId: w.ids.file }) },
  {
    method: "files.delete",
    params: async (_w, c) => {
      const sessionId = await freshSession(c);
      return { fileId: (await c.files.attach({ sessionId, name: "gone.txt" }, new TextEncoder().encode("x"), { contentType: "text/plain" })).id };
    },
  },
  { method: "files.units.read", params: (w) => ({ fileId: w.ids.file }) },

  { method: "history.search", params: () => ({ pattern: "Hello", mode: "grep" }) },
  { method: "history.read", params: (w) => ({ ...sid(w), scopes: ["turn_full"] }) },
  { method: "memory.search", params: () => ({ text: "pelicans", mode: "keyword" }) },
  { method: "memory.facts.add", params: (w) => ({ ...sid(w), kind: "preference", statement: "Ann also keeps herons" }) },
  { method: "memory.facts.list", params: sid },
  { method: "memory.facts.get", params: (w) => ({ memoryId: w.ids.fact }) },
  { method: "memory.facts.edit", params: async (w, c) => ({ memoryId: (await c.memory.facts.add({ sessionId: w.ids.session, kind: "preference", statement: "to be edited" })).memory.id, statement: "edited" }) },
  {
    method: "memory.facts.remove",
    params: async (w, c) => ({ ...sid(w), memoryId: (await c.memory.facts.add({ sessionId: w.ids.session, kind: "preference", statement: "to be removed" })).memory.id }),
  },
  { method: "memory.facts.history", params: (w) => ({ memoryId: w.ids.fact }) },
  { method: "memory.facts.members", params: (w) => ({ memoryId: w.ids.fact }) },
  { method: "memory.facts.import", params: (w) => ({ ...sid(w), items: [{ externalKey: `import-${crypto.randomUUID()}`, kind: "preference", statement: "Imported fact", createdAt: "2026-01-02T03:04:05.000Z" }] }) },
  { method: "memory.labels.list", params: () => ({}) },
  { method: "memory.labels.create", as: "root", params: () => ({ name: freshLabel(), purpose: "category", description: "made by conformance" }) },
  { method: "memory.labels.update", as: "root", params: async (_w, c) => ({ labelId: (await c.memory.labels.create({ name: freshLabel() })).label.id, description: "described" }) },
  { method: "memory.labels.delete", as: "root", params: async (_w, c) => ({ labelId: (await c.memory.labels.create({ name: freshLabel() })).label.id }) },
  { method: "memory.admin.tombstones.list", as: "root", params: () => ({}) },
  { method: "memory.admin.tombstones.lift", as: "root", params: () => ({ tombstoneId: FAKE }), error: "tombstone_not_found" },
  { method: "memory.admin.embeddings.status", as: "root", params: () => ({}) },
  { method: "memory.admin.export", as: "root", params: () => ({ limit: 5 }) },
  { method: "memory.admin.tag", as: "root", params: (w) => ({ tags: { [w.ids.session]: ["conformance"] } }) },

  { method: "models.list", params: () => ({}) },
  { method: "models.get", params: () => ({ address: "fake:scripted" }) },
  { method: "usage.report", params: () => ({ groupBy: "type" }) },
  { method: "usage.active", params: () => ({}) },

  { method: "config.describe", params: () => ({}) },
  { method: "config.explain", params: () => ({ key: "embedding" }) },
  { method: "config.doctor", params: () => ({}) },
  { method: "config.keys", params: () => ({}) },
  { method: "session_types.list", params: () => ({}) },
  { method: "session_types.get", params: () => ({ code: "chat" }) },
  { method: "session_types.settings.get", params: () => ({ code: "chat" }) },
  { method: "session_types.settings.versions", params: () => ({ code: "chat" }) },
  { method: "session_types.settings.diff", params: () => ({ code: "chat", from: 0 }) },
  {
    method: "session_types.settings.update",
    params: async (_w, c) => {
      const { settings } = await c.sessionTypes.settings.get({ code: "chat" });
      return { code: "chat", config: { operations: { memory: { options: { visibility: "owner" } } } }, ...(settings?.runtime === null || settings?.runtime === undefined ? {} : { runtime: settings.runtime }) };
    },
  },
  // the latest version put back: nothing is written, and the guards of an update (the runtime among them) have run on that path
  {
    method: "session_types.settings.restore",
    params: async (_w, c) => {
      const { settings } = await c.sessionTypes.settings.get({ code: "chat" });
      return { code: "chat", version: settings!.version };
    },
  },

  { method: "traces.turn.get", params: tid },
  { method: "traces.turn.read", params: tid },
  { method: "traces.session.build", params: sid },

  { method: "jobs.list", params: sid },
  { method: "jobs.get", params: () => ({ jobId: "j_000000000000" }), error: "job_not_found" },
  { method: "jobs.cancel", params: () => ({ jobId: "j_000000000000" }), error: "job_not_found" },

  // the world has no projects base to fill: a project is proven by its refusals (tests/host/Projects.test.ts proves the rest), and the list by its empty answer
  { method: "projects.create", params: () => ({ name: "p", repos: ["not/absolute"] }), error: "project_path_invalid" },
  { method: "projects.add", params: () => ({ path: "not/absolute" }), error: "project_path_invalid" },
  { method: "projects.get", params: () => ({ projectId: "nope" }), error: "project_not_found" },
  { method: "projects.list", params: () => ({}) },
  { method: "projects.summaries", params: () => ({}) },
  { method: "projects.folders.shared", params: () => ({}) },
  { method: "projects.update", params: () => ({ projectId: "nope", name: "x" }), error: "project_not_found" },
  { method: "projects.remove", params: () => ({ projectId: "nope" }), error: "project_not_found" },
  { method: "projects.repos.list", params: () => ({ projectId: "nope" }), error: "project_not_found" },
  { method: "projects.repos.add", params: () => ({ projectId: "nope", path: "/x" }), error: "project_not_found" },
  { method: "projects.repos.remove", params: () => ({ projectId: "nope", repoId: "r" }), error: "project_not_found" },
  { method: "projects.repos.redetect", params: () => ({ projectId: "nope", repoId: "r" }), error: "project_not_found" },
  { method: "projects.people.list", params: () => ({ projectId: "nope" }), error: "project_not_found" },
  { method: "projects.people.add", params: () => ({ projectId: "nope", person: "bob" }), error: "project_not_found" },
  { method: "projects.people.remove", params: () => ({ projectId: "nope", person: "bob" }), error: "project_not_found" },
  { method: "projects.workspaces.create", params: () => ({ projectId: "nope", name: "task" }), error: "project_not_found" },
  { method: "projects.workspaces.list", params: () => ({ projectId: "nope" }), error: "project_not_found" },
  { method: "projects.workspaces.setup_approve", params: () => ({ projectId: "nope", repo: "api", command: "make" }), error: "project_not_found" },
  { method: "projects.workspaces.recreate", params: () => ({ projectId: "nope", name: "task" }), error: "project_not_found" },
  { method: "projects.workspaces.lineage", params: () => ({ projectId: "nope" }), error: "project_not_found" },
  { method: "projects.workspaces.status", params: () => ({ projectId: "nope" }), error: "project_not_found" },
  { method: "projects.workspaces.remove", params: () => ({ projectId: "nope", name: "task" }), error: "project_not_found" },

  // an issue needs a project: proven by its refusals (tests/host/Issues.test.ts proves the rest), and the board by the refusal of a project nobody has
  { method: "issues.create", params: () => ({ title: "t", projectId: "nope" }), error: "project_not_found" },
  { method: "issues.get", params: () => ({ issueId: "nope" }), error: "issue_not_found" },
  { method: "issues.list", params: () => ({ projectId: "nope" }), error: "project_not_found" },
  { method: "issues.update", params: () => ({ issueId: "nope", title: "x" }), error: "issue_not_found" },
  { method: "issues.comment", params: () => ({ issueId: "nope", text: "x" }), error: "issue_not_found" },
  { method: "issues.events", params: () => ({ issueId: "nope" }), error: "issue_not_found" },
  // terminals: the conformance host runs none (`terminals.enabled` is off), so each answers the gate; the real thing is tests/api/Terminals.test.ts
  { method: "terminals.create", params: () => ({ cols: 80, rows: 24 }), error: "terminals_not_configured" },
  { method: "terminals.list", params: () => ({}), error: "terminals_not_configured" },
  { method: "terminals.get", params: () => ({ id: "nope" }), error: "terminals_not_configured" },
  { method: "terminals.close", params: () => ({ id: "nope" }), error: "terminals_not_configured" },
  { method: "terminals.resize", params: () => ({ id: "nope", cols: 80, rows: 24 }), error: "terminals_not_configured" },
  { method: "terminals.input", params: () => ({ id: "nope", dataB64: "AA==" }), error: "terminals_not_configured" },
  { method: "terminals.ack", params: () => ({ id: "nope", chars: 0 }), error: "terminals_not_configured" },
  { method: "terminals.update", params: () => ({ id: "nope", shared: true }), error: "terminals_not_configured" },
  { method: "terminals.shells", params: () => ({}), error: "terminals_not_configured" },

  // speech (dictation): the world has a fake engine and no network; the model is not downloaded, so a local start is refused and no session exists
  // harnesses: the status of the four vendor CLIs; none is installed in the world, so every row is missing
  { method: "harnesses.status", params: () => ({}) },
  // sign in opens a terminal: the conformance host runs none, so it answers the gate; the real thing is tests/api/HarnessSignIn.test.ts
  { method: "harnesses.sign_in", params: () => ({ harnessId: "codex" }), error: "terminals_not_configured" },
  { method: "harnesses.models", params: () => ({}) },
  { method: "speech.status", params: () => ({}) },
  { method: "speech.download", params: () => ({ consent: true }) },
  { method: "speech.download_cancel", params: () => ({}) },
  { method: "speech.model_remove", params: () => ({ modelId: "whisper-tiny" }) },
  { method: "speech.start", params: () => ({ run: 1 }), error: "speech_model_missing" },
  { method: "speech.audio", params: () => ({ sessionId: "nope", run: 1, seq: 0, pcmB64: "AAAA" }), error: "speech_session_not_found" },
  { method: "speech.stop", params: () => ({ sessionId: "nope", run: 1 }), error: "speech_session_not_found" },
  { method: "speech.consent", params: () => ({ model: "openai:whisper-1", granted: true }) },

  // events, notifications and webhooks: the answers that need no state (an unknown id is proven by its coded refusal)
  { method: "events.read", params: () => ({ types: ["**"], limit: 5 }) },
  { method: "notifications.list", params: () => ({ limit: 5 }) },
  { method: "notifications.mark_seen", params: () => ({ all: true }) },
  { method: "notifications.dismiss", params: () => ({ ids: [FAKE] }) },
  { method: "notifications.answer_self_edit", params: () => ({ approvalId: FAKE, decision: "reject" }), error: "self_edit_not_found" },

  // self-edit jobs, browser grants and captures, automation and the orchestrator: each is proven by the refusal of an id nobody has
  // (the real behaviour is in the tests of its own feature)
  { method: "self_edit.status", params: () => ({ jobId: FAKE }), error: "self_edit_not_found" },
  { method: "self_edit.cancel", params: () => ({ jobId: FAKE, commandId: "c1", expectedRevision: 1 }), error: "self_edit_not_found" },
  { method: "self_edit.retry", params: () => ({ jobId: FAKE, commandId: "c1", expectedRevision: 1 }), error: "self_edit_not_found" },
  {
    method: "self_edit.create",
    params: () => ({
      requestId: "r1",
      sessionId: FAKE,
      target: { repoIdentity: "repo", baseCheckout: "/nope", baseRef: "main", capturedBaseSha: "0".repeat(40), deploymentId: "d1", deployedBuildId: "b1" },
      authorization: { worktree: true, envCopy: false, localMerge: false, restart: false, executionMode: "trusted_same_user", commands: [{ purpose: "gate", argv: ["true"], timeoutMs: 1000 }] },
      deadline: "2999-01-01T00:00:00.000Z",
    }),
    error: "self_edit_invalid",
  },
  { method: "browser.grants.list", params: () => ({ sessionId: FAKE }), error: "session_not_found" },
  { method: "browser.grants.create", params: () => ({ sessionId: FAKE, requestId: "r1", origins: ["https://example.com"], expiresAt: 4_000_000_000_000 }), error: "session_not_found" },
  { method: "browser.grants.revoke", params: () => ({ grantId: FAKE, expectedRevision: 1 }), error: "browser_resource_not_found" },
  { method: "browser.actions.pending", params: () => ({ sessionId: FAKE }), error: "session_not_found" },
  // the computer controller: bind then unbind leaves the host unbound, so the claim and the receipt of an unknown action refuse `version_conflict`
  { method: "computer.controller.bind", params: () => ({ controllerInstanceId: "conformance", controllerEpoch: 1 }) },
  { method: "computer.controller.unbind", params: () => ({ controllerInstanceId: "conformance" }) },
  { method: "computer.actions.pending", params: () => ({ sessionId: FAKE }), error: "session_not_found" },
  { method: "computer.actions.claim", params: () => ({ actionId: FAKE, controllerInstanceId: "conformance", controllerEpoch: 1 }), error: "version_conflict" },
  { method: "computer.actions.receipt", params: () => ({ actionId: FAKE, receipt: { kind: "closed", actionId: FAKE, identity: { tenant: "default", sessionId: FAKE, targetId: FAKE, controllerInstanceId: "conformance", controllerEpoch: 1, leaseEpoch: 1, grantId: FAKE, expiresAt: 4_000_000_000_000 } } }), error: "version_conflict" },
  { method: "computer.status", params: () => ({ sessionId: FAKE }), error: "session_not_found" },
  { method: "computer.grants.revoke", params: () => ({ grantId: FAKE, expectedRevision: 1 }), error: "automation_resource_not_found" },
  { method: "computer.resume", params: () => ({ targetId: FAKE }), error: "automation_resource_not_found" },
  { method: "computer.takeover.report", params: () => ({ targetId: FAKE, reason: "user_takeover" }), error: "automation_resource_not_found" },
  { method: "computer.captures.upload", params: () => ({ actionId: FAKE, controllerInstanceId: "conformance", controllerEpoch: 1, artifactId: FAKE, dataBase64: "AA==" }), error: "version_conflict" },
  { method: "computer.consent.screenshots", params: () => ({ enabled: false }) },
  { method: "browser.captures.get", params: () => ({ captureId: FAKE }), error: "browser_resource_not_found" },
  { method: "browser.captures.list", params: () => ({ sessionId: FAKE }), error: "session_not_found" },
  { method: "browser.captures.read", params: () => ({ captureId: FAKE }), error: "browser_resource_not_found" },
  { method: "browser.captures.promote", params: () => ({ captureId: FAKE }), error: "browser_resource_not_found" },
  { method: "automation.scripts.create", params: () => ({ sessionId: FAKE, name: "s", source: "", manifest: { apiVersion: 1, language: "javascript" } }), error: "session_not_found" },
  { method: "automation.scripts.update", params: () => ({ scriptId: FAKE, expectedRevision: 1, name: "s", source: "", manifest: { apiVersion: 1, language: "javascript" } }), error: "automation_script_not_found" },
  { method: "automation.scripts.list", params: () => ({ sessionId: FAKE }), error: "session_not_found" },
  { method: "automation.scripts.get", params: () => ({ scriptId: FAKE }), error: "automation_script_not_found" },
  { method: "automation.scripts.delete", params: () => ({ scriptId: FAKE, expectedRevision: 1 }), error: "automation_script_not_found" },
  { method: "automation.runs.retry", params: () => ({ runId: FAKE, requestId: "r1", grantId: FAKE, inputs: {} }), error: "automation_resource_not_found" },
  { method: "automation.runs.start", params: () => ({ sessionId: FAKE, requestId: "r1", grantId: FAKE, inputs: {} }), error: "session_not_found" },
  { method: "automation.runs.get", params: () => ({ runId: FAKE }), error: "automation_resource_not_found" },
  { method: "automation.runs.list", params: () => ({ sessionId: FAKE }), error: "session_not_found" },
  { method: "automation.runs.cancel", params: () => ({ runId: FAKE, expectedRevision: 1 }), error: "automation_resource_not_found" },
  { method: "automation.artifacts.get", params: () => ({ artifactId: FAKE }), error: "automation_resource_not_found" },
  { method: "automation.artifacts.list", params: () => ({ runId: FAKE }), error: "automation_resource_not_found" },
  { method: "automation.artifacts.read", params: () => ({ artifactId: FAKE }), error: "automation_resource_not_found" },
  { method: "automation.artifacts.promote", params: () => ({ artifactId: FAKE }), error: "automation_resource_not_found" },
  {
    method: "automation.grants.request",
    params: () => ({
      sessionId: FAKE,
      requestId: "r1",
      scriptId: FAKE,
      revision: 1,
      inputs: {},
      target: "windows_local",
      policy: {
        network: { kind: "public_origins", origins: [] },
        uploadFileIds: [],
        limits: { durationMs: 1000, maxPages: 1, logBytes: 1000, resultBytes: 1000, assertionCount: 1, artifactBytes: 1000, artifactTotalBytes: 1000, artifactCount: 1, scratchBytes: 1000, memoryBytes: 1000, processCount: 1, cpuCount: 1 },
        capture: { kind: "standard", screenshots: false, downloads: false, logs: false },
      },
      sensitiveTraceRequested: false,
      expiresAt: 4_000_000_000_000,
    }),
    error: "session_not_found",
  },
  { method: "automation.grants.get", params: () => ({ grantId: FAKE }), error: "automation_resource_not_found" },
  { method: "automation.grants.list", params: () => ({ sessionId: FAKE }), error: "session_not_found" },
  { method: "automation.grants.decide", params: () => ({ grantId: FAKE, expectedRevision: 1, decision: "deny", allowSensitiveCapture: false }), error: "automation_resource_not_found" },
  { method: "automation.grants.revoke", params: () => ({ grantId: FAKE, expectedRevision: 1 }), error: "automation_resource_not_found" },
  { method: "projects.orchestrator.ensure", params: () => ({ projectId: "nope" }), error: "project_not_found" },
  { method: "notifications.settings.get", params: () => ({}) },
  { method: "notifications.settings.set", params: () => ({ preferences: { turn_finished: { os: true } } }) },
  { method: "notifications.hook_scripts.get", as: "root", params: () => ({}) },
  { method: "notifications.hook_scripts.set", as: "root", params: () => ({ kind: "question_waiting", script: null }), error: "invalid_params" },
  { method: "client.log", params: () => ({ events: [{ kind: "slow_fetch", name: "GET /x", ms: 900, status: 200 }] }) },
  { method: "presence.set", params: () => ({ clientId: FAKE, visible: true, focusedSessionId: null, typing: false }) },
  { method: "webhooks.create", params: () => ({ url: "not a url", eventTypes: ["session.*"] }), error: "webhook_url_invalid" },
  { method: "webhooks.list", params: () => ({}) },
  { method: "webhooks.update", params: () => ({ id: FAKE, enabled: false }), error: "webhook_not_found" },
  { method: "webhooks.delete", params: () => ({ id: FAKE }), error: "webhook_not_found" },
  { method: "webhooks.test", params: () => ({ id: FAKE }), error: "webhook_not_found" },
  { method: "webhooks.deliveries", params: () => ({ id: FAKE }), error: "webhook_not_found" },
  { method: "webhooks.inbound_create", params: () => ({ name: "Bad Name" }), error: "inbound_hook_invalid" },
  { method: "webhooks.inbound_list", params: () => ({}) },
  { method: "webhooks.inbound_delete", params: () => ({ name: "no-such-hook" }), error: "inbound_hook_not_found" },

  { method: "admin.files.collect", params: () => ({}) },
  { method: "admin.drain", params: () => ({}) },
  // driven last, apart from the loops (Conformance.test.ts): a drained host refuses new turns
  { method: "host.drain", params: () => ({ timeoutSeconds: 1 }) },
];

/** The subscriptions: driven apart (they have no request, only events). */
export const SUBSCRIPTIONS = ["turns.follow", "sessions.watch", "approvals.watch", "jobs.watch", "memory.watch", "host.events", "presence.watch"] as const;

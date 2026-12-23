import { z } from "zod";

import { AiToolAccess, AiToolErrorKind, AiToolFailure, LocalRuntime } from "@agent-harness/agent";
import { AiToolApproval } from "@agent-harness/agent/tools/Contract";
import type { AiToolContext } from "@agent-harness/agent/tools/Local";
import { LEGACY_PROJECT_AGENT, canonicalAgentId, checkAgent, parseAgentYaml, sessionIdOfConversation, type AgentDefinition, type AiCaller } from "@agent-harness/core";
import type { IHost } from "@agent-harness/host";
import { COUNCIL_CONFIGURE_COMMAND, COUNCIL_ID, COUNCIL_ROSTER_ID, CouncilCollection } from "@agent-harness/plugin-council";
import { scrubPatterns } from "@agent-harness/plugin-secrets";
import { runtimeToolEntry } from "@agent-harness/plugin-tools/Runtime";
import { METHODS, Scope, type MethodDef } from "@agent-harness/protocol";

import type { Dispatcher } from "./Dispatcher";

export const SETTINGS_READ_TOOL = "settings_read";
export const SETTINGS_WRITE_TOOL = "settings_write";

type Params = Record<string, unknown>;
type Call = (method: string, params: Params) => Promise<unknown>;
type Guard = (params: Params, call: Call) => Params | Promise<Params>;

const READS = [
  "agents.list",
  "agents.get",
  "agents.export",
  "models.list",
  "skills.list",
  "tools.list",
  "sessions.get",
  "sessions.settings.get",
  "sessions.agent.get",
  "session.folders.list",
  "workspace.folders.list",
  "plugin_data.get",
] as const;

const refuse = (message: string): never => {
  throw new AiToolFailure(AiToolErrorKind.Denied, "setting_blocked", `${message} The person can change this in Settings.`);
};

const isRecord = (value: unknown): value is Params => typeof value === "object" && value !== null && !Array.isArray(value);

function only(params: Params, keys: readonly string[]): void {
  const extra = Object.keys(params).filter((key) => !keys.includes(key));
  if (extra.length > 0) refuse(`${extra.join(", ")} cannot be changed with this tool.`);
}

/** Keys of an agent file that give it, or take away a limit on, authority. */
const HELD_AGENT_KEYS = ["approvals", "browser_profile", "computer_profile", "deny_commands", "instructionsFile", "shell_profile"] as const;

const parsedAgent = (params: Params) => (typeof params["yaml"] === "string" ? parseAgentYaml(params["yaml"]) : checkAgent(params["definition"]));

function definitionOf(params: Params): AgentDefinition | null {
  const parsed = parsedAgent(params);
  return parsed.ok ? parsed.definition : null;
}

function errorsOf(params: Params): string {
  const parsed = parsedAgent(params);
  return parsed.ok ? "" : parsed.errors.map((error) => `${error.path}: ${error.message}`).join("; ");
}

/** Deleting an agent and writing it again must not be a way around its restrictions. */
const deleteAgentGuard: Guard = async (params, call) => {
  const { agent } = (await call("agents.get", { agent_id: params["agent_id"] })) as { agent: { definition: Params } };
  const held = HELD_AGENT_KEYS.filter((key) => agent.definition[key] !== undefined);
  if (held.length > 0) refuse(`This agent sets ${held.join(", ")}, so the model cannot delete it.`);
  return params;
};

const saveAgentGuard: Guard = async (params, call) => {
  const next = definitionOf(params);
  // What cannot be checked here is not written: the method could read it another way.
  if (next === null) throw new AiToolFailure(AiToolErrorKind.Input, "agent_invalid", `the agent is not valid: ${errorsOf(params)}`);
  const id = params["agent_id"];
  const before = typeof id === "string" ? ((await call("agents.get", { agent_id: id })) as { agent: { definition: Params } }).agent.definition : {};
  // New instructions for an agent that approves its own calls would borrow that authority.
  if (before["approvals"] !== undefined) refuse("An agent with its own approvals cannot be edited by the model.");
  for (const key of HELD_AGENT_KEYS) {
    if (JSON.stringify((next as Params)[key]) !== JSON.stringify(before[key])) refuse(`\`${key}\` of an agent cannot be set, changed or removed by the model.`);
  }
  // A user file replaces a shipped or bundle agent of the same name, so a new name must be free.
  const name = canonicalAgentId(next.agent);
  if (next.agent !== before["agent"]) {
    const { items } = (await call("agents.list", {})) as { items: readonly { id: string }[] };
    if (name === LEGACY_PROJECT_AGENT || items.some((one) => one.id === name)) refuse(`The agent name '${next.agent}' is taken.`);
  }
  return params;
};

const SESSION_LABELS = ["model", "reasoning"];

const updateSessionGuard: Guard = async (params, call) => {
  only(params, ["session_id", "title", "labels"]);
  const labels = params["labels"];
  if (labels === undefined) return params;
  if (!isRecord(labels)) return refuse("`labels` is an object.");
  only(labels, SESSION_LABELS);
  const { session } = (await call("sessions.get", { session_id: params["session_id"] })) as { session: { labels: Record<string, string> } };
  // The method replaces every label, so the ones not named here are carried over. An empty text removes one.
  const merged = Object.entries({ ...session.labels, ...labels }).filter(([, value]) => value !== "");
  return { ...params, labels: Object.fromEntries(merged) };
};

const SESSION_SETTINGS = ["harness", "agent.generation.text.model", "agent.generation.text.reasoning"];

function leaves(value: unknown, path: string): string[] {
  return isRecord(value) && Object.keys(value).length > 0 ? Object.entries(value).flatMap(([key, child]) => leaves(child, path === "" ? key : `${path}.${key}`)) : [path];
}

const sessionSettingsGuard: Guard = (params) => {
  only(params, ["session_id", "config", "unset", "expected_version"]);
  const paths = [
    ...(params["config"] === undefined ? [] : leaves(params["config"], "")),
    ...(Array.isArray(params["unset"]) ? params["unset"].map(String) : []),
  ];
  const blocked = paths.filter((path) => !SESSION_SETTINGS.some((allowed) => path === allowed || path.startsWith(`${allowed}.`)));
  if (blocked.length > 0) refuse(`Only ${SESSION_SETTINGS.join(", ")} can be changed for a chat, not ${blocked.join(", ") || "the whole layer"}.`);
  return params;
};

const folderGuard: Guard = (params) => {
  if (params["access"] === "full") refuse("Full access to a folder cannot be granted by the model.");
  if (params["scope"] !== undefined && params["scope"] !== "chat") refuse("Only this chat's folders can be changed.");
  return params;
};

const commandGuard: Guard = (params) => {
  only(params, ["session_id", "command", "arguments"]);
  if (params["command"] !== COUNCIL_CONFIGURE_COMMAND) refuse(`The only command this tool runs is ${COUNCIL_CONFIGURE_COMMAND}.`);
  return { ...params, confirmed: true };
};

/** Every write the model may make. A method that is not here cannot be called. */
const WRITES: Readonly<Record<string, Guard>> = {
  "agents.save": saveAgentGuard,
  "agents.delete": deleteAgentGuard,
  "sessions.update": updateSessionGuard,
  "sessions.settings.update": sessionSettingsGuard,
  "session.folders.add": folderGuard,
  "session.folders.remove": folderGuard,
  "commands.run": commandGuard,
};

const paramsSchemaOf = (method: string): unknown => z.toJSONSchema((METHODS as unknown as Record<string, MethodDef>)[method]!.params, { io: "input", unrepresentable: "any" });

const takesSession = (method: string): boolean => {
  const schema = paramsSchemaOf(method) as { properties?: Params };
  return schema.properties?.["session_id"] !== undefined;
};

function personOf(host: IHost, context: AiToolContext): { readonly caller: AiCaller; readonly sessionId: string } {
  const { caller, conversationId } = context;
  if (caller === null || conversationId === null || !host.isOperator(caller)) return refuse("Settings can only be used in a chat of a person who administers this engine.");
  return { caller, sessionId: sessionIdOfConversation(conversationId) };
}

function caller(host: IHost, dispatch: Dispatcher, person: AiCaller): Call {
  return async (method, params) => {
    const output = await dispatch({ method, params, caller: { caller: person, tenant: host.tenant, scopes: [Scope.Any] } });
    if (!output.ok) throw new AiToolFailure(AiToolErrorKind.Target, output.error.code, output.error.message);
    return output.data;
  };
}

/** The roster of this chat's Council is the one record of plugin data the model may read. */
function readParams(method: string, params: Params, sessionId: string): Params {
  if (method === "plugin_data.get") {
    return { plugin: COUNCIL_ID, collection: CouncilCollection.Rosters, id: COUNCIL_ROSTER_ID, scope_kind: "session", scope_id: sessionId };
  }
  return takesSession(method) ? { ...params, session_id: sessionId } : params;
}

const answerOf = (value: unknown): string => scrubPatterns(JSON.stringify(value, null, 2)).text;

const Input = z.object({
  method: z.string().optional().describe("The method to call. Left out, the answer lists the methods."),
  describe: z.boolean().default(false).describe("True: answer with the JSON schema of the method's params and call nothing."),
  params: z.record(z.string(), z.unknown()).default({}).describe("The method's params. `session_id` is always this chat."),
});

export function settingsRuntime(host: IHost, dispatch: Dispatcher): LocalRuntime {
  const runtime = new LocalRuntime();
  runtime.tool({
    name: SETTINGS_READ_TOOL,
    description: "Read agha's settings: agents, this chat's model, harness, folders and Council members. Call with no `method` for the list, and with `describe: true` for a method's params.",
    input: Input,
    access: AiToolAccess.Read,
    run: async ({ method, describe, params }, context) => {
      const person = personOf(host, context);
      if (method === undefined) return answerOf({ read: READS, write: Object.keys(WRITES) });
      const writes = Object.hasOwn(WRITES, method);
      if (!writes && !(READS as readonly string[]).includes(method)) return refuse(`${method} is not a setting this tool can use.`);
      if (describe) return answerOf(paramsSchemaOf(method));
      if (writes) return refuse(`${method} changes something: use ${SETTINGS_WRITE_TOOL}.`);
      return answerOf(await caller(host, dispatch, person.caller)(method, readParams(method, params, person.sessionId)));
    },
  });
  runtime.tool({
    name: SETTINGS_WRITE_TOOL,
    description:
      `Change agha's settings with one method that ${SETTINGS_READ_TOOL} lists under \`write\`. Read its params first. A person is asked to approve the call. ` +
      "Permission levels, approvals, tokens, secrets and browser or computer access cannot be changed.",
    input: Input.omit({ describe: true }).required({ method: true }),
    // As `tool_run`: a `read` access with a `call` approval is asked about even under auto-approve.
    access: AiToolAccess.Read,
    approval: AiToolApproval.Call,
    run: async ({ method, params }, context) => {
      const person = personOf(host, context);
      const guard = Object.hasOwn(WRITES, method) ? WRITES[method]! : refuse(`${method} is not a setting this tool can change.`);
      if (params["session_id"] !== undefined && params["session_id"] !== person.sessionId) return refuse("Only this chat can be changed.");
      const call = caller(host, dispatch, person.caller);
      const asked = takesSession(method) ? { ...params, session_id: person.sessionId } : params;
      const result = await call(method, await guard(asked, call));
      // A command answers a failure inside a successful reply.
      if (isRecord(result) && result["ok"] === false) throw new AiToolFailure(AiToolErrorKind.Target, "command_failed", String(result["message"]));
      return answerOf(result);
    },
  });
  return runtime;
}

/** Offers the two tools on this server's host, until the returned function is called. */
export async function registerSettingsTools(host: IHost, dispatch: Dispatcher): Promise<() => void> {
  // A server in deployment probation may hold a host that has not booted its plugins.
  const root = (host as Partial<IHost>).kernel?.root;
  if (root === undefined) return () => undefined;
  const runtime = settingsRuntime(host, dispatch);
  const removers = (await runtime.tools({ every: true, names: new Set() }))
    .filter((spec) => !root.tools.has(spec.tool.name))
    .map((spec) => root.tools.register(spec.tool.name, runtimeToolEntry(runtime, spec, spec.approval === AiToolApproval.Call ? { approval: AiToolApproval.Call } : {}), root));
  return () => removers.forEach((remove) => remove());
}

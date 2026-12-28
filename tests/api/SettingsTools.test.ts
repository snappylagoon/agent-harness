import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { BUNDLED_MODULES } from "@agent-harness/api/Modules";
import { SETTINGS_READ_TOOL, SETTINGS_WRITE_TOOL } from "@agent-harness/api/SettingsTools";

import { quietChat } from "../host/QuietChat";
import { ANN, cleanup, startServer, type Running } from "./Support";

let running: Running;
let sessionId: string;

const pluginRows = (agents: string) => [
  { id: "clock", module: "@agent-harness/plugin-clock/System" },
  { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql::memory:" } },
  { id: "models", module: "@agent-harness/plugin-models/Inline" },
  { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hi"], cycle: true } },
  { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
  { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
  { id: "data", module: "@agent-harness/plugin-data/Data", options: { apiAllow: ["council/rosters"] } },
  { id: "council", module: "@agent-harness/plugin-council/Council" },
  { id: "skills-internal", module: "@agent-harness/plugin-skills/Internal" },
  { id: "agents-directory", module: "@agent-harness/plugin-agents/Directory", options: { user: agents, create: true, shipped: true } },
] as never;

beforeAll(async () => {
  const agents = `${(await import("node:os")).tmpdir().replaceAll("\\", "/")}/settings-tools-${crypto.randomUUID()}`;
  running = await startServer({ plugins: pluginRows(agents) });
  sessionId = (await running.host.createSession({ caller: ANN })).session.id;
});
afterAll(cleanup);

async function useOn(server: Running, conversationId: string, tool: string, input: Record<string, unknown>, caller = ANN): Promise<string> {
  const entry = server.host.kernel.root.tools.get(tool)!;
  return String(await entry.handler(input, { signal: new AbortController().signal, extras: { caller, conversationId: conversationId.replaceAll("-", "") } }));
}

async function use(tool: string, input: Record<string, unknown>, caller = ANN): Promise<string> {
  return useOn(running, sessionId, tool, input, caller);
}

const write = (method: string, params: Record<string, unknown>) => use(SETTINGS_WRITE_TOOL, { method, params });
const yaml = (extra = "") => `version: 1\nagent: dispatcher\ndescription: Delegates\ninstructions: Delegate.\ndelegates: [assistant]\n${extra}`;

describe("the settings tools", () => {
  test("are offered by the server, a write marked to ask", () => {
    const tools = running.host.kernel.root.tools;
    expect(tools.get(SETTINGS_READ_TOOL)).toMatchObject({ access: "read" });
    expect(tools.get(SETTINGS_READ_TOOL)?.approval).toBeUndefined();
    expect(tools.get(SETTINGS_WRITE_TOOL)).toMatchObject({ access: "read", approval: "call" });
  });

  test("create an agent that is listed at once", async () => {
    await write("agents.save", { yaml: yaml() });
    expect(await use(SETTINGS_READ_TOOL, { method: "agents.list" })).toContain("dispatcher");
  });

  test("change the chat's title and model, keeping its other labels", async () => {
    await write("sessions.update", { labels: { reasoning: "low" } });
    await write("sessions.update", { title: "Renamed", labels: { model: "fake:scripted" } });
    const { session } = await running.host.getSession({ caller: ANN, sessionId });
    expect(session.title).toBe("Renamed");
    expect(session.labels).toMatchObject({ reasoning: "low", model: "fake:scripted" });
  });

  test("add a folder to this chat and read it back", async () => {
    const path = running.dir;
    await write("session.folders.add", { path });
    expect(await use(SETTINGS_READ_TOOL, { method: "session.folders.list", params: { session_id: "other" } })).toContain("ask");
  });

  test("save this chat's Council members and read them back", async () => {
    const member = { kind: "agent", agentId: "plain-member" };
    const roster = JSON.stringify({ members: [member], chair: member });
    await expect(write("commands.run", { command: "council:configure", arguments: { roster } })).rejects.toThrow("Open a Council session");
    const chat = sessionId;
    sessionId = (await running.host.createSession({ caller: ANN, sessionType: "council" })).session.id;
    await write("commands.run", { command: "council:configure", arguments: { roster } });
    expect(await use(SETTINGS_READ_TOOL, { method: "plugin_data.get" })).toContain("plain-member");
    sessionId = chat;
  });

  test("save this chat's Council members through the bundled modules", async () => {
    const agents = `${(await import("node:os")).tmpdir().replaceAll("\\", "/")}/settings-tools-bundled-${crypto.randomUUID()}`;
    const bundled = await startServer({ modules: BUNDLED_MODULES, plugins: pluginRows(agents) });
    const member = { kind: "agent", agentId: "bundled-member" };
    const roster = JSON.stringify({ members: [member], chair: member });
    const chat = (await bundled.host.createSession({ caller: ANN })).session.id;
    await expect(useOn(bundled, chat, SETTINGS_WRITE_TOOL, { method: "commands.run", params: { command: "council:configure", arguments: { roster } } })).rejects.toThrow("Open a Council session");
    const council = (await bundled.host.createSession({ caller: ANN, sessionType: "council" })).session.id;
    await useOn(bundled, council, SETTINGS_WRITE_TOOL, { method: "commands.run", params: { command: "council:configure", arguments: { roster } } });
    expect(await useOn(bundled, council, SETTINGS_READ_TOOL, { method: "plugin_data.get" })).toContain("bundled-member");
  }, 60_000);

  test.each(["assistant", "agha", "orchestrator"])("do not make an agent that takes the name %s", async (name) => {
    await expect(write("agents.save", { yaml: yaml().replace("dispatcher", name).replace("[assistant]", "[plain]") })).rejects.toThrow("is taken");
  });

  test("do not edit an agent that approves its own calls", async () => {
    await running.host.saveAgent({ yaml: yaml("approvals:\n  autoApprove: write\n").replace("dispatcher", "trusted") });
    await expect(write("agents.save", { agent_id: "trusted", yaml: yaml().replace("dispatcher", "trusted") })).rejects.toThrow("cannot be edited");
  });

  test.each([
    ["an agent with its own approvals", "agents.save", { yaml: yaml("approvals:\n  autoApprove: write\n").replace("dispatcher", "bold") }, "approvals"],
    ["a permission level of the chat", "sessions.settings.update", { config: { agent: { approvals: { autoApprove: "delete" } } } }, "autoApprove"],
    ["replacing the chat's settings", "sessions.settings.update", { config: {}, replace: true }, "replace"],
    ["a label that is not a model choice", "sessions.update", { labels: { council: "true" } }, "council"],
    ["full access to a folder", "session.folders.add", { path: "/tmp", access: "full" }, "Full access"],
    ["another command", "commands.run", { command: "clear" }, "council:configure"],
    ["another chat", "sessions.update", { session_id: "other", title: "x" }, "Only this chat"],
    ["a method that is not listed", "tokens.create", {}, "not a setting"],
  ])("refuse %s", async (_name, method, params, reason) => {
    await expect(write(method, params)).rejects.toThrow(reason);
  });

  test("delete an agent, but not one that holds restrictions", async () => {
    await write("agents.save", { yaml: yaml().replace("dispatcher", "plain") });
    await expect(write("agents.delete", { agent_id: "plain" })).resolves.toContain("version");
    await running.host.saveAgent({ yaml: yaml("shell_profile: read_only\n").replace("dispatcher", "held") });
    await expect(write("agents.delete", { agent_id: "held" })).rejects.toThrow("shell_profile");
  });

  test("do nothing when the call has no person", async () => {
    const entry = running.host.kernel.root.tools.get(SETTINGS_READ_TOOL)!;
    const call = async () => await entry.handler({}, { signal: new AbortController().signal, extras: {} });
    await expect(call()).rejects.toThrow("administers");
  });
});

test("a write in a turn asks the person, also under the highest auto-approve", async () => {
  const input = { method: "sessions.update", params: { title: "By the model" } };
  const asked: string[] = [];
  const approver = async (ask: { readonly title: string }) => { asked.push(ask.title); return false; };
  const agent = { model: "fake:scripted", approver: approver as never, settings: { approvals: { autoApprove: "delete" as const } } };
  const own = await startServer({ agent }, {}, { replies: [{ tools: [{ name: SETTINGS_WRITE_TOOL, input }] }, "done"], cycle: false });
  const { session } = await own.host.createSession({ caller: ANN });
  await own.host.generate({ caller: ANN, sessionId: session.id, message: "Rename this chat." });
  expect(asked).toEqual([`Allow ${SETTINGS_WRITE_TOOL}?`]);
  expect((await own.host.getSession({ caller: ANN, sessionId: session.id })).session.title).not.toBe("By the model");
}, 60_000);

test("Assistant loads the agha-settings skill and reads the settings", async () => {
  const replies = [
    JSON.stringify({ tools: [], skills: [], reason: "Let the agent load the skill." }),
    { tools: [{ name: "skills", input: { op: "load", skill_name: "agha-settings" } }] },
    { tools: [{ name: SETTINGS_READ_TOOL, input: { method: "agents.list" } }] },
    "done",
  ];
  const own = await startServer({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql::memory:" } },
      { id: "models", module: "@agent-harness/plugin-models/Inline" },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "skills-internal", module: "@agent-harness/plugin-skills/Internal" },
      { id: "agents-directory", module: "@agent-harness/plugin-agents/Directory", options: { shipped: true } },
    ] as never,
  });
  await quietChat(own.host);
  const { session } = await own.host.createSession({ caller: ANN });
  const { turn } = await own.host.generate({ caller: ANN, sessionId: session.id, message: "Which agents are there?" });
  const calls = await own.host.withEnv(({ uow }) => uow.toolCalls.ofTurn(turn.id));
  const outputOf = (name: string) => String(calls.find(({ call }) => call.name === name)?.call.result?.output);
  expect(outputOf("skills")).toContain(SETTINGS_WRITE_TOOL);
  expect(outputOf(SETTINGS_READ_TOOL)).toContain("assistant");
}, 60_000);

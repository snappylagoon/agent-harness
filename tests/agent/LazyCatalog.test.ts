import { describe, expect, test } from "bun:test";
import { startServing } from "@agent-harness/agent/tools/Serve";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { AiAgent } from "@agent-harness/agent/Agent";
import { CATALOG_TOOLS, MCP_LOADING } from "@agent-harness/core/CatalogNames";
import type { CatalogServer, ICatalogSource } from "@agent-harness/agent/Catalog";
import { catalogEntries, selectTools } from "@agent-harness/agent/Catalog";
import { loadedIn } from "@agent-harness/agent/records/Catalog";
import { resolveTools } from "@agent-harness/agent/tools/Toolset";
import { AiToolAccess, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import { LocalRuntime } from "@agent-harness/agent/tools/Local";
import { AiToolRouter } from "@agent-harness/agent/tools/Router";
import type { AiAgentResponse } from "@agent-harness/agent/Response";
import { ManualClock } from "@agent-harness/core/Clock";
import { countingIds } from "@agent-harness/core/Ids";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { AiAgentEventKind, AiCliHost, AiPermissionMode, AiSkillSchema, BuiltinTool, FILE_TOOLS, builtinTools, chooseShell } from "@agent-harness/agent";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { AiCallerSchema, ContextKind } from "@agent-harness/core";
import { AGHA_MCP_SERVER } from "@agent-harness/core/McpNames";
import { ScriptedGenerator, answer, chatTexts, chatToolNames, chatToolResults, eventsOf, toolCall } from "./EngineSupport";
import { ClaudeCodeBinding, CodexBinding, PiBinding } from "@agent-harness/harnesses";
import { AT } from "./support";


const local = (...tools: readonly (readonly [string, AiToolAccess, string])[]): LocalRuntime => {
  const runtime = new LocalRuntime();
  for (const [name, access, description] of tools) {
    runtime.tool({ name, description, input: z.object({}), access, run: () => `${name} ran` });
  }
  return runtime;
};

const READ = AiToolAccess.Read;
const WRITE = AiToolAccess.Write;
const docsRuntime = (): LocalRuntime => local(["read", READ, "Read a page."], ["secret", READ, "A secret page."]);
const router = (docs: LocalRuntime = docsRuntime()): AiToolRouter =>
  new AiToolRouter([
    { name: "github", runtime: local(["list_issues", READ, "List issues.\nMore text."], ["create_issue", WRITE, "Create an issue."]) },
    { name: "docs", runtime: docs },
    { name: "notes", runtime: local(["add", READ, "Add a note."]) },
  ]);

function servers(extra: Partial<Record<string, CatalogServer>> = {}): CatalogServer[] {
  const server = (id: string, loading: CatalogServer["loading"], tools: [string, AiToolAccess, string][], status = "connected"): CatalogServer => ({
    id,
    status,
    loading,
    tools: tools.map(([name, access, description]) => ({ name: `${id}___${name}`, access, description })),
  });
  return [
    server("github", MCP_LOADING.OnDemand, [["list_issues", READ, "List issues."], ["create_issue", WRITE, "Create an issue."]]),
    server("docs", MCP_LOADING.OnDemand, [["read", READ, "Read a page."], ["secret", READ, "A secret page."], ["extra", READ, "A new tool."]]),
    server("notes", MCP_LOADING.Always, [["add", READ, "Add a note."]]),
    { id: "broken", status: "failed", loading: MCP_LOADING.OnDemand, tools: [] },
  ].map((one) => extra[one.id] ?? one);
}

type Options = { settings?: Record<string, unknown>; approver?: boolean; docs?: LocalRuntime };

function world(script: ConstructorParameters<typeof ScriptedGenerator>, options: Options = {}) {
  const generator = new ScriptedGenerator(...script);
  const source: ICatalogSource = { servers: () => servers() };
  const agent = new AiAgent("triage", {
    model: "test:m",
    client: generator,
    clock: new ManualClock(AT),
    ids: countingIds("id"),
    tools: router(options.docs),
    catalog: source,
    ...(options.settings === undefined ? {} : { settings: options.settings }),
    ...(options.approver === true ? { approver: async () => true } : {}),
  });
  return { agent, generator };
}

const toolNames = chatToolNames;
const catalogMessages = (request: ChatRequest): string[] => chatTexts(request).filter((text) => text.includes("Tools you can load"));
const resultsOf = chatToolResults;

async function ask(w: ReturnType<typeof world>, text = "go", previous?: AiAgentResponse): Promise<AiAgentResponse> {
  return await w.agent.request(text, previous === undefined ? {} : { previous });
}

describe("the catalog: what is listed, past the filters a turn applies", () => {
  test.each([
    {
      name: "default: on-demand tools listed sorted, a write nobody can approve is not",
      options: {},
      listed: ["- list_issues: List issues.", "- read: Read a page.", "- secret: A secret page."],
      unlisted: ["create_issue", "notes (on demand)", "- add"],
    },
    { name: "a deny rule hides the tool", options: { settings: { permissions: { deny: ["docs___secret"] } } }, listed: ["- read:"], unlisted: ["secret"] },
    {
      name: "the enabled list hides what it does not name",
      options: { settings: { tools: { enabled: ["github___list_issues", "notes___add"] } } },
      listed: ["- list_issues:"],
      unlisted: ["docs", "secret"],
    },
    { name: "a person who can approve sees the write too", options: { approver: true }, listed: ["- create_issue: Create an issue."], unlisted: [] },
  ])("$name", async ({ options, listed, unlisted }) => {
    const w = world([answer("ok")], options as Options);
    await ask(w);
    const [text = ""] = catalogMessages(w.generator.requests[0] as ChatRequest);
    for (const piece of listed) {
      expect(text).toContain(piece);
    }
    for (const piece of unlisted) {
      expect(text).not.toContain(piece);
    }
  });

  test("an entry is the first line of the description, capped, with the server and loaded", async () => {
    const runtime = router();
    const toolset = await resolveTools(runtime, aiToolListEverything(), {
      canApprove: false,
      catalog: { serverOf: (name) => (name.startsWith("github___") ? { id: "github", onDemand: true } : null) },
    });
    expect(catalogEntries(toolset)).toEqual([{ kind: "tool", server: "github", name: "github___list_issues", description: "List issues.", loaded: false }]);
  });
});

describe("loading: on-demand tools wait, always-on and catalog tools are offered", () => {
  test("the first request offers the always-on, own and catalog tools only, sorted", async () => {
    const w = world([answer("ok")]);
    await ask(w);
    expect(toolNames(w.generator.requests[0] as ChatRequest)).toEqual([CATALOG_TOOLS.ListMcps, CATALOG_TOOLS.LoadTools, "notes___add"]);
  });

  test("a call to a tool that was not loaded is refused", async () => {
    const w = world([toolCall("docs___read"), answer("done")]);
    await ask(w);
    expect(resultsOf(w.generator.requests[1] as ChatRequest).join()).toContain("not_enabled");
  });
});

describe("load_tools", () => {
  const load = (input: Record<string, unknown>) => [toolCall(CATALOG_TOOLS.LoadTools, { input }), answer("done")] as const;
  test.each([
    { name: "short names with the server", input: { server: "docs", tools: ["read"] }, text: "Loaded: docs___read", offered: ["docs___read"] },
    { name: "full names, no server", input: { tools: ["docs___read", "github___list_issues"] }, text: "Loaded: docs___read, github___list_issues", offered: ["docs___read", "github___list_issues"] },
    { name: "an always-on tool is already loaded", input: { tools: ["notes___add"] }, text: "Already loaded: notes___add", offered: [] },
    { name: "a mix says both", input: { tools: ["notes___add", "docs___read"] }, text: "Already loaded: notes___add", offered: ["docs___read"] },
    { name: "an unknown name loads nothing", input: { server: "docs", tools: ["nope"] }, text: "'docs___nope': it is not in the catalog", offered: [] },
    { name: "an unknown server is named", input: { server: "ghost", tools: ["x"] }, text: "No MCP server named 'ghost'", offered: [] },
    { name: "a write nobody can approve is refused", input: { server: "github", tools: ["create_issue"] }, text: "needs a person's approval", offered: [] },
    { name: "one bad name refuses the whole list", input: { server: "docs", tools: ["read", "nope"] }, text: "Nothing was loaded", offered: [] },
  ])("$name", async ({ input, text, offered }) => {
    const w = world([...load(input)]);
    await ask(w);
    const second = w.generator.requests[1] as ChatRequest;
    expect(resultsOf(second).join("\n")).toContain(text);
    expect(toolNames(second).filter((name) => name !== "notes___add" && !(Object.values(CATALOG_TOOLS) as string[]).includes(name))).toEqual([...offered]);
  });

  test("a deny rule refuses the load, and says why", async () => {
    const w = world([...load({ server: "docs", tools: ["secret"] })], { settings: { permissions: { deny: ["docs___secret"] } } });
    await ask(w);
    expect(resultsOf(w.generator.requests[1] as ChatRequest).join()).toContain("a permission rule denies it");
  });

  test("a loaded tool can be called in the next pass", async () => {
    const w = world([toolCall(CATALOG_TOOLS.LoadTools, { id: "a", input: { server: "docs", tools: ["read"] } }), toolCall("docs___read", { id: "b" }), answer("done")]);
    await ask(w);
    expect(resultsOf(w.generator.requests[2] as ChatRequest).at(-1)).toBe("read ran");
  });
});

describe("the loaded set grows and comes back with the transcript", () => {
  test("the next turn starts with the tools the last one loaded, and its tools start with the last one's", async () => {
    const w = world([toolCall(CATALOG_TOOLS.LoadTools, { input: { tools: ["docs___read"] } }), answer("one"), answer("two")]);
    const first = await ask(w);
    await ask(w, "again", first);
    const last = toolNames(w.generator.requests[1] as ChatRequest);
    const next = toolNames(w.generator.requests[2] as ChatRequest);
    expect(next.slice(0, last.length)).toEqual(last);
    expect(next).toContain("docs___read");
  });

  test("the catalog message is stored once and not repeated while it is the same", async () => {
    const w = world([answer("one"), answer("two")]);
    const first = await ask(w);
    await ask(w, "again", first);
    expect(catalogMessages(w.generator.requests[1] as ChatRequest)).toHaveLength(1);
  });

  test("a changed catalog is appended, and says it replaces the earlier one", async () => {
    const docs = docsRuntime();
    const w = world([answer("one"), answer("two")], { docs });
    const first = await ask(w);
    docs.tool({ name: "extra", description: "A new tool.", input: z.object({}), access: READ, run: () => "x" });
    await ask(w, "again", first);
    const [old, replacement] = catalogMessages(w.generator.requests[1] as ChatRequest);
    expect(old).not.toContain("extra");
    expect(replacement).toContain("- extra: A new tool.");
    expect(replacement).toContain("replaces any earlier one");
  });

  test("select adds to the set, stores a record, and the record is read back", async () => {
    const toolset = await resolveTools(router(), aiToolListEverything(), {
      canApprove: false,
      catalog: { serverOf: (name) => (name.startsWith("docs___") ? { id: "docs", onDemand: true } : null) },
    });
    expect(toolset.specs.has("docs___read")).toBe(false);
    const done = selectTools(toolset, ["docs___read"], "catalog_select");
    expect(done.added).toEqual(["docs___read"]);
    expect(toolset.specs.has("docs___read")).toBe(true);
    expect(toolset.enabled.names.has("docs___read")).toBe(true);
    expect([...loadedIn([done.message as never])]).toEqual(["docs___read"]);
    expect(selectTools(toolset, ["docs___nope"], "catalog_select").refused).toHaveProperty("docs___nope");
  });
});

describe("list_mcps", () => {
  const listed = async (script: ConstructorParameters<typeof ScriptedGenerator>) => {
    const w = world(script);
    await ask(w);
    const last = w.generator.requests.at(-1) as ChatRequest;
    return resultsOf(last).filter((out) => out.startsWith("{")).map((out) => JSON.parse(out) as Record<string, unknown>);
  };

  test("without a server: one row per server, an off or failed one with its status and no tools", async () => {
    const [rows] = await listed([toolCall(CATALOG_TOOLS.ListMcps), answer("ok")]);
    expect(rows).toEqual({
      servers: [
        { id: "broken", status: "failed", loading: "on_demand", tools: 0, loaded: 0 },
        { id: "docs", status: "connected", loading: "on_demand", tools: 2, loaded: 0 },
        { id: "github", status: "connected", loading: "on_demand", tools: 1, loaded: 0 },
        { id: "notes", status: "connected", loading: "always", tools: 1, loaded: 1 },
      ],
    });
  });

  test("with a server: its tools, one line each, no schemas, and loaded follows the loaded set", async () => {
    const out = await listed([
      toolCall(CATALOG_TOOLS.LoadTools, { id: "a", input: { tools: ["docs___read"] } }),
      toolCall(CATALOG_TOOLS.ListMcps, { id: "b", input: { server: "docs" } }),
      answer("ok"),
    ]);
    expect(out.at(-1)).toEqual({
      server: "docs",
      status: "connected",
      loading: "on_demand",
      tools: [
        { name: "docs___read", description: "Read a page.", access: "read", loaded: true },
        { name: "docs___secret", description: "A secret page.", access: "read", loaded: false },
      ],
    });
  });
});

describe("the context composition counts the tools sent in the request", () => {
  test("a tool loaded mid-turn is a tool definition of the next request's composition, and of no earlier one", async () => {
    const w = world([toolCall(CATALOG_TOOLS.LoadTools, { input: { tools: ["docs___read"] } }), answer("done")]);
    const events: AiAgentEvent[] = [];
    await w.agent.request("go").onEvent((event) => void events.push(event));
    const asked = eventsOf(events, AiAgentEventKind.ModelRequested);
    const defined = (index: number): string[] => (asked[index]?.composition ?? []).filter((part) => part.kind === ContextKind.ToolDefinition).map((part) => part.name ?? "");
    expect(asked).toHaveLength(2);
    expect([defined(0).includes("docs___read"), defined(1).includes("docs___read")]).toEqual([false, true]);
    expect(defined(1).sort()).toEqual(toolNames(w.generator.requests[1] as ChatRequest).sort());
  });
});

test("a progressive agent opens a skill and its permitted tool while a denied tool stays hidden", async () => {
  const generator = new ScriptedGenerator(
    toolCall("skills", { id: "skill", input: { skill_name: "workspace-note" } }),
    toolCall(CATALOG_TOOLS.LoadTools, { id: "load", input: { tools: ["note_read"] } }),
    toolCall("note_read", { id: "read" }),
    answer("Done"),
  );
  const agent = new AiAgent("fixture", {
    model: "test:m",
    client: generator,
    tools: local(["bash", READ, "Run a command."], ["note_read", READ, "Read a note."], ["note_delete", WRITE, "Delete a note."]),
    progressive: true,
    skills: [
      AiSkillSchema.parse({ name: "index", description: "Find the right skill.", template: "Start from the user goal.", directory: "", loading: "inline" }),
      AiSkillSchema.parse({ name: "workspace-note", description: "Find a note.", template: "Read a workspace note.", allowedTools: ["note_read"], directory: "", loading: "on_demand" }),
    ],
    settings: { permissions: { deny: ["note_delete"] } },
  });
  await agent.request("Read the note.");
  expect(toolNames(generator.requests[0]!)).toEqual(["bash", CATALOG_TOOLS.ListMcps, CATALOG_TOOLS.LoadTools, "skills"]);
  expect(JSON.stringify(generator.requests[0]!.messages)).toContain("Start from the user goal.");
  expect(chatTexts(generator.requests[0]!).join("\n")).not.toContain("Read a workspace note.");
  expect(resultsOf(generator.requests[1]!).join("\n")).toContain("Read a workspace note.");
  expect(toolNames(generator.requests[2]!)).toContain("note_read");
  expect(generator.requests.flatMap(toolNames)).not.toContain("note_delete");
  expect(resultsOf(generator.requests[3]!).join("\n")).toContain("note_read ran");
});

test("native Agha can write with the offered Bash tool in a progressive turn", async () => {
  const root = await mkdtemp(join(tmpdir(), "agha-progressive-write-"));
  const shell = chooseShell();
  const command = shell.kind === "cmd" ? "echo written>fixture.txt"
    : shell.kind === "pwsh" || shell.kind === "powershell" ? "Set-Content -LiteralPath fixture.txt -Value written"
    : "echo written > fixture.txt";
  const tools = builtinTools(root, { tools: [BuiltinTool.Bash], shell });
  try {
    const generator = new ScriptedGenerator(toolCall(BuiltinTool.Bash, { id: "write", input: { command } }), answer("Done"));
    const agent = new AiAgent("fixture", {
      model: "test:m",
      client: generator,
      tools,
      progressive: true,
      settings: { permissions: { mode: AiPermissionMode.Bypass } },
    });
    const result = await agent.request("Write the fixture.");
    expect(result.status).toBe("completed");
    expect((await readFile(join(root, "fixture.txt"), "utf8")).trim()).toBe("written");
  } finally {
    await tools.aclose();
    await rm(root, { recursive: true, force: true });
  }
});

test("a progressive turn offers the file and search tools at once, without load_tools", async () => {
  const root = await mkdtemp(join(tmpdir(), "agha-progressive-files-"));
  const tools = builtinTools(root, { tools: [BuiltinTool.Bash, ...FILE_TOOLS], shell: chooseShell() });
  try {
    const generator = new ScriptedGenerator(answer("ok"));
    const agent = new AiAgent("fixture", { model: "test:m", client: generator, tools, progressive: true, settings: { permissions: { mode: AiPermissionMode.Bypass } } });
    await agent.request("go");
    const offered = toolNames(generator.requests[0] as ChatRequest);
    expect(offered).toEqual(expect.arrayContaining([BuiltinTool.Bash, ...FILE_TOOLS]));
  } finally {
    await tools.aclose();
    await rm(root, { recursive: true, force: true });
  }
});

const acpNaming = {
  server: AGHA_MCP_SERVER,
  callIdKey: "acp/toolCallId",
  cliTool: (name: string) => name,
  plain: (name: string) => name,
};

test.each([
  ["Claude Code", new ClaudeCodeBinding()],
  ["Codex", new CodexBinding()],
  ["Pi", new PiBinding()],
  ["Grok ACP bridge", acpNaming],
  ["Antigravity ACP bridge", acpNaming],
] as const)("%s can use the stable MCP relay only for loaded tools", async (_name, naming) => {
  const clock = new ManualClock(AT);
  const generator = new ScriptedGenerator(answer("ok"));
  const runtime = local(["note_read", READ, "Read a note."], ["note_write", WRITE, "Write a note."], ["note_delete", WRITE, "Delete a note."]);
  const toolset = await resolveTools(runtime, aiToolListEverything(), {
    canApprove: true,
    progressive: true,
    permissions: { deny: ["note_delete"] },
    catalog: { serverOf: () => ({ id: "fixture", onDemand: true }) },
  });
  const never = Promise.withResolvers<string>().promise;
  await using host = new AiCliHost(naming, {
    serveTools: startServing,
    clock, generator, tools: runtime, toolset, approver: async () => true, askTimeout: null, approvalTimeout: null,
    ids: countingIds("bridge"), caller: AiCallerSchema.parse({ id: "fixture" }), autoApprove: null, permissions: null,
    cancellation: { requested: null, wait: () => never },
  });
  const bridge = await host.open();
  const rpc = async (method: string, params: Record<string, unknown> = {}) => {
    const response = await fetch(bridge.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bridge.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(3000),
    });
    const parsed = await response.json() as { result: { tools?: { name: string }[]; isError?: boolean; content?: { text: string }[] } };
    expect(response.ok).toBe(true);
    return parsed.result;
  };
  const names = (await rpc("tools/list")).tools?.map(({ name }) => name);
  expect(names).toContain(CATALOG_TOOLS.CallLoadedTool);
  expect(names).not.toContain("note_write");
  const call = (name: string) => rpc("tools/call", { name: CATALOG_TOOLS.CallLoadedTool, arguments: { name, input: {} } });
  expect((await call("note_read")).isError).toBe(true);
  selectTools(toolset, ["note_read", "note_write"], CATALOG_TOOLS.LoadTools);
  expect((await call("note_read")).content?.[0]?.text).toBe("note_read ran");
  expect((await call("note_write")).content?.[0]?.text).toBe("note_write ran");
  expect((await call("note_delete")).isError).toBe(true);
});

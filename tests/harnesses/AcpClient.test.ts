import { describe, expect, test } from "bun:test";
import { AiMessageSchema } from "@agent-harness/core/Messages";
import { AiRole, storedFileTextPart, type IAiFileResolver } from "@agent-harness/core";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { AGHA_MCP_SERVER } from "@agent-harness/core/McpNames";
import { AiSteering, aiSteer } from "@agent-harness/agent/engine/Steering";
import { AiAgentCommandName, AiPermissionMode, AiToolAccess, BuiltinTool } from "@agent-harness/agent";
import { SKILLS_TOOL } from "@agent-harness/agent/SkillsTool";
import { AiToolSpecSchema } from "@agent-harness/agent/tools/Contract";
import { AiPermissionSettingsSchema } from "@agent-harness/agent/tools/Permissions";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import type { IAiHarnessServices } from "@agent-harness/agent/harness/Services";
import type { AiHarnessSignal } from "@agent-harness/agent/harness/Signals";
import { createScriptedAcpPeer, step, type PeerStep } from "../../packages/acp/src/testing";
import { ANTIGRAVITY_DIALECT, AcpClient, AcpHarness, AcpSessionPhase, GROK_DIALECT, type AcpClientOptions } from "@agent-harness/harnesses";
import { agentContext, user as userMessage } from "../agent/EngineSupport";

const INIT = { protocolVersion: 1, agentCapabilities: { loadSession: false }, authMethods: [{ id: "cached_token", name: "Cached token" }] };
const handshake = (init: unknown = INIT): PeerStep[] => [
  step.expect("initialize", { protocolVersion: 1, clientCapabilities: { terminal: false } }, { reply: init }),
  step.expect("authenticate", { methodId: "cached_token" }, { reply: {} }),
  step.expect("session/new", { cwd: "/work", mcpServers: [] }, { reply: { sessionId: "sess1" } }),
];
const chunk = (text: string) => step.notify("session/update", { sessionId: "sess1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } });
const END = step.reply({ stopReason: "end_turn" }, "p");
const PROMPT = step.expect("session/prompt", { sessionId: "sess1" }, { label: "p" });

function harnessOver(script: PeerStep[], extra: { cancelTimeoutMs?: number } = {}) {
  const { peer, duplex } = createScriptedAcpPeer({ role: "agent", script });
  const harness = new AcpHarness({
    dialect: GROK_DIALECT,
    cwd: "/work",
    clientFactory: (options: AcpClientOptions) => AcpClient.over(duplex, options),
    ...extra,
  });
  return { peer, harness };
}

const user = AiMessageSchema.parse({ id: "u1", role: "user", content: [{ kind: "text", text: "hello" }] });
const context = { settings: { modelId: "grok-test" }, system: null, messages: [user], availableSummaries: [], turn: { messages: [user] } } as unknown as AiAgentContext;
const stepOf = (approver: ((ask: unknown) => Promise<boolean>) | null): IAiHarnessServices =>
  ({
    toolset: { specs: new Map(), enabled: [] },
    approver,
    autoApprove: null,
    caller: { id: "tester" },
    permissions: null,
    askTimeout: null,
    approvalTimeout: null,
    ids: () => "turn1",
    clock: { now: () => new Date() },
    cancellation: { requested: null, wait: () => new Promise<string>(() => undefined) },
    generator: {},
    tools: null,
  }) as unknown as IAiHarnessServices;

async function collect(harness: AcpHarness, services: IAiHarnessServices): Promise<AiHarnessSignal[]> {
  const out: AiHarnessSignal[] = [];
  for await (const signal of harness.signals(context, services)) out.push(signal);
  return out;
}
const kinds = (signals: readonly AiHarnessSignal[]) => signals.map((s) => s.signal);
const endOf = (signals: readonly AiHarnessSignal[]) => signals.at(-1) as Extract<AiHarnessSignal, { signal: "harness_end" }>;

test.each([true, false])("Antigravity uses the native replay window when model selection is accepted (%s)", async (accepted) => {
  const model = "gemini-4-neon";
  const { peer, duplex } = createScriptedAcpPeer({
    role: "agent",
    script: [
      step.expect("initialize", undefined, { reply: INIT }),
      step.expect("session/new", { cwd: "/work" }, { reply: { sessionId: "sess1" } }),
      step.expect("session/set_mode", { sessionId: "sess1" }, { reply: {} }),
      step.expect("session/set_config_option", { sessionId: "sess1", configId: "model", value: model },
        accepted ? { reply: {} } : { error: { code: -32602, message: "Model unavailable" } }),
      PROMPT,
      END,
    ],
  });
  const harness = new AcpHarness({
    dialect: ANTIGRAVITY_DIALECT, cwd: "/work", model,
    clientFactory: (options) => AcpClient.over(duplex, options),
  });
  const previous = userMessage("old", "Earlier detail. " + "word ".repeat(52_000));
  const replay = agentContext([previous, userMessage("now", "Current request.")], { turnLength: 1 });
  const signals: AiHarnessSignal[] = [];
  for await (const signal of harness.signals(replay, stepOf(async () => false))) signals.push(signal);
  expect(endOf(signals).status).toBe("completed");
  await peer.done();
  const prompt = peer.received.find((message) => "method" in message && message.method === "session/prompt");
  expect(JSON.stringify(prompt).includes("Earlier detail.")).toBe(accepted);
});

test("a stored text attachment reaches the session prompt as inlined text", async () => {
  const { peer, harness } = harnessOver([...handshake(), PROMPT, END]);
  const attached = AiMessageSchema.parse({
    id: "u1",
    role: AiRole.USER,
    content: [
      { kind: "text", text: "read [pasted-text.txt](attachment:file_1)" },
      { kind: "file", mediaType: "text/plain", name: "pasted-text", source: { kind: "stored_file", fileId: "file_1", sha256: "a".repeat(64) } },
    ],
  });
  const withFile = { settings: { modelId: "grok-test" }, system: null, messages: [attached], availableSummaries: [], turn: { messages: [attached] } } as unknown as AiAgentContext;
  const files: IAiFileResolver = {
    async resolve(ref, capabilities) {
      return storedFileTextPart({ name: "pasted-text.txt", mediaType: ref.mediaType }, "pasted fixture", capabilities);
    },
  };
  const signals: AiHarnessSignal[] = [];
  for await (const signal of harness.signals(withFile, { ...stepOf(async () => false), files })) signals.push(signal);
  expect(endOf(signals).status).toBe("completed");
  await peer.done();
  const prompt = peer.received.find((message) => "method" in message && message.method === "session/prompt") as
    | { params?: { prompt?: { text?: string }[] } }
    | undefined;
  const text = prompt?.params?.prompt?.[0]?.text ?? "";
  expect(text).toContain('read pasted-text.txt\n<file name="pasted-text.txt" media_type="text/plain">\npasted fixture\n</file>');
  expect(text).not.toContain("](attachment:file_1)");
});

const toolCall = (kind: string) =>
  step.notify("session/update", { sessionId: "sess1", update: { sessionUpdate: "tool_call", toolCallId: "c1", title: "Write a.ts", kind, status: "pending", rawInput: { path: "a.ts" } } });
const permission = (expectOption: string) =>
  step.request(
    "session/request_permission",
    {
      sessionId: "sess1",
      toolCall: { toolCallId: "c1", title: "Write a.ts", kind: "edit", rawInput: { path: "a.ts" } },
      options: [
        { optionId: "ao", name: "Allow", kind: "allow_once" },
        { optionId: "ro", name: "Reject", kind: "reject_once" },
      ],
    },
    { result: { outcome: { outcome: "selected", optionId: expectOption } } },
  );
const toolDone = step.notify("session/update", { sessionId: "sess1", update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", content: [{ type: "content", content: { type: "text", text: "written" } }] } });

test.each([true, false])("Antigravity continues the same session with interrupt=%s", async interrupt => {
  const { peer, duplex } = createScriptedAcpPeer({
    role: "agent",
    script: [
      step.expect("initialize", {}, { reply: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } }),
      step.expect("session/new", {}, { reply: { sessionId: "sess1" } }),
      step.expect("session/set_mode", {}, { reply: {} }),
      PROMPT,
      chunk("starting"),
      ...(interrupt ? [step.expect("session/cancel", { sessionId: "sess1" }), step.reply({ stopReason: "cancelled" }, "p")] : [END]),
      step.expect("session/prompt", { sessionId: "sess1", prompt: [{ type: "text", text: "correction" }] }, { label: "second" }),
      chunk("updated"),
      step.reply({ stopReason: "end_turn" }, "second"),
    ],
  });
  const harness = new AcpHarness({ dialect: ANTIGRAVITY_DIALECT, cwd: "/work", clientFactory: options => AcpClient.over(duplex, options) });
  const steering = new AiSteering();
  const steer = aiSteer(AiAgentCommandName.Inject, userMessage("u2", "correction"), { interrupt });
  const out: AiHarnessSignal[] = [];
  for await (const signal of harness.signals(context, { ...stepOf(async () => true), steering })) {
    if (out.length === 0) steering.submit(steer);
    out.push(signal);
  }
  await peer.done();
  expect(endOf(out).status).toBe("completed");
  expect(steering.takeDelivered()).toEqual([steer]);
});

test("a background update cannot reopen a cancelled ACP prompt", async () => {
  const { peer, harness } = harnessOver([...handshake(), PROMPT, step.reply({ stopReason: "cancelled" }, "p")]);
  const steering = new AiSteering();
  const steer = aiSteer(AiAgentCommandName.Inject, userMessage("u2"), { interrupt: false });
  steering.submit(steer);
  const out = await collect(harness, { ...stepOf(async () => true), steering });
  await peer.done();
  expect(endOf(out).status).toBe("canceled");
  expect(steering.close()).toEqual([steer]);
});

describe("AcpHarness over a scripted Grok", () => {
  test.each([
    { input: { CommandLine: "git status --short" }, approved: true },
    { input: { command_line: "git log -n 5 --oneline" }, approved: true },
    { input: { CommandLine: "git reset --hard" }, approved: false },
    { input: { CommandLine: "git status --short; unknown_program" }, approved: false },
    { input: { toolSummary: "No command supplied" }, approved: false },
  ])("read-only ACP command fields keep their access ceiling: %j", async ({ input, approved }) => {
    let asked = 0;
    const request = {
      sessionId: "sess1",
      toolCall: { toolCallId: "c1", title: "Run command", kind: "execute", rawInput: input },
      options: [{ optionId: "ao", name: "Allow", kind: "allow_once" }, { optionId: "ro", name: "Reject", kind: "reject_once" }],
    };
    const { peer, harness } = harnessOver([
      ...handshake(), PROMPT,
      step.notify("session/update", { sessionId: "sess1", update: { sessionUpdate: "tool_call", ...request.toolCall, status: "pending" } }),
      step.request("session/request_permission", request, { result: { outcome: { outcome: "selected", optionId: approved ? "ao" : "ro" } } }),
      step.notify("session/update", { sessionId: "sess1", update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: approved ? "completed" : "failed" } }), END,
    ]);
    const services = {
      ...stepOf(async () => { asked += 1; return true; }),
      toolAccess: AiToolAccess.Read,
      permissions: AiPermissionSettingsSchema.parse({ mode: AiPermissionMode.Bypass }),
    };
    const out = await collect(harness, services);
    expect(asked).toBe(0);
    expect(endOf(out).status).toBe("completed");
    await peer.done();
  });

  test("text turn: signals in order and a completed end", async () => {
    const { peer, harness } = harnessOver([...handshake(), PROMPT, chunk("Hel"), chunk("lo"), END]);
    const out = await collect(harness, stepOf(async () => true));
    expect(kinds(out)).toEqual(["model_started", "model_delta", "model_delta", "model_finished", "harness_reported", "harness_end"]);
    expect(endOf(out).status).toBe("completed");
    expect(harness.sessionId).toBe("sess1");
    await peer.done();
  });

  test("tool call allowed: asked, decided yes, started, ended, and allow_once chosen", async () => {
    const { peer, harness } = harnessOver([...handshake(), PROMPT, toolCall("edit"), permission("ao"), toolDone, END]);
    const out = await collect(harness, stepOf(async () => true));
    expect(kinds(out)).toEqual(["model_started", "model_finished", "approval_asked", "approval_decided", "tool_started", "tool_ended", "harness_reported", "harness_end"]);
    expect(endOf(out).status).toBe("completed");
    await peer.done();
  });

  test("tool call denied: reject_once chosen and the turn ends canceled, no tool start", async () => {
    const { peer, harness } = harnessOver([...handshake(), PROMPT, toolCall("edit"), permission("ro")]);
    const out = await collect(harness, stepOf(async () => false));
    expect(kinds(out)).not.toContain("tool_started");
    expect(kinds(out)).toContain("approval_decided");
    expect(endOf(out).status).toBe("canceled");
    await peer.done();
  });

  test("read-only agent denies edit permission without asking the approver", async () => {
    let asked = 0;
    const { peer, harness } = harnessOver([...handshake(), PROMPT, toolCall("edit"), permission("ro"), END]);
    const services = { ...stepOf(async () => { asked += 1; return true; }), toolAccess: AiToolAccess.Read };
    const out = await collect(harness, services);
    expect(asked).toBe(0);
    expect(endOf(out).status).toBe("completed");
    await peer.done();
  });

  test("serves agha MCP server in session/new when host tools are offered", async () => {
    let seenServers: AcpClientOptions["mcpServers"] = [];
    const { peer, duplex } = createScriptedAcpPeer({
      role: "agent",
      script: [
        step.expect("initialize", { protocolVersion: 1, clientCapabilities: { terminal: false } }, { reply: INIT }),
        step.expect("authenticate", { methodId: "cached_token" }, { reply: {} }),
        step.expect("session/new", { cwd: "/work" }, { reply: { sessionId: "sess1" } }),
        PROMPT,
        chunk("ok"),
        END,
      ],
    });
    const harness = new AcpHarness({
      dialect: GROK_DIALECT,
      cwd: "/work",
      clientFactory: (options: AcpClientOptions) => {
        seenServers = options.mcpServers ?? [];
        return AcpClient.over(duplex, options);
      },
    });
    const services = {
      ...stepOf(async () => true),
      toolset: {
        specs: new Map([
          ["agent_explorer", { tool: { name: "agent_explorer", description: "explore", inputSchema: { type: "object", properties: {} } }, access: AiToolAccess.Read, location: "server", approval: "none", timeoutSeconds: 10 }],
        ]),
        enabled: { names: new Set(["agent_explorer"]), every: false },
      },
    } as unknown as IAiHarnessServices;
    const out = await collect(harness, services);
    expect(endOf(out).status).toBe("completed");
    expect(seenServers).toHaveLength(1);
    expect(seenServers[0]).toMatchObject({ type: "http", name: AGHA_MCP_SERVER });
    await peer.done();
  });

  test("a process that dies mid turn ends the turn failed", async () => {
    const { harness } = harnessOver([...handshake(), PROMPT, chunk("par"), step.close()]);
    const out = await collect(harness, stepOf(async () => true));
    expect(endOf(out).status).toBe("failed");
    expect(endOf(out).error?.code).toBe(AiErrorCode.CliNoResult);
  });

  test("authenticate refused: failed with the sign-in code, no session", async () => {
    const { harness } = harnessOver([
      step.expect("initialize", {}, { reply: INIT }),
      step.expect("authenticate", { methodId: "cached_token" }, { error: { code: -32000, message: "not signed in" } }),
    ]);
    const out = await collect(harness, stepOf(async () => true));
    expect(kinds(out)).toEqual(["harness_end"]);
    expect(endOf(out).error?.code).toBe(AiErrorCode.AuthRequired);
  });

  test("the agent offers no cached_token: failed with the sign-in code", async () => {
    const { harness } = harnessOver([step.expect("initialize", {}, { reply: { ...INIT, authMethods: [{ id: "other", name: "x" }] } })]);
    const out = await collect(harness, stepOf(async () => true));
    expect(endOf(out).error?.code).toBe(AiErrorCode.AuthRequired);
  });

  test("nobody can approve: the agent is not even started", async () => {
    const { peer, harness } = harnessOver([]);
    const out = await collect(harness, stepOf(null));
    expect(endOf(out).error?.code).toBe(AiErrorCode.CliApprovalUnavailable);
    expect(peer.received).toHaveLength(0);
  });
});

describe("AcpClient", () => {
  const handlers = { onUpdate: () => undefined, onPermission: async () => ({ outcome: { outcome: "cancelled" as const } }), onTurnLost: () => undefined };
  const clientOver = (script: PeerStep[], extra: Partial<AcpClientOptions> = {}) => {
    const { peer, duplex } = createScriptedAcpPeer({ role: "agent", script });
    return { peer, client: AcpClient.over(duplex, { dialect: GROK_DIALECT, cwd: "/work", handlers, ...extra }) };
  };

  test("cancel is a notification; a cancelled stop reason returns the session to idle", async () => {
    const { peer, client } = clientOver([...handshake(), PROMPT, step.expect("session/cancel", { sessionId: "sess1" }), step.reply({ stopReason: "cancelled" }, "p")]);
    await client.open();
    const turn = client.prompt("t1", "go");
    await Bun.sleep(20);
    client.cancel("t1");
    expect(await turn).toEqual({ kind: "stopped", stopReason: "cancelled" });
    expect(client.state.phase).toBe(AcpSessionPhase.Idle);
    await peer.done();
    await client.close();
  });

  test("a cancel the agent never confirms closes the session after the timeout", async () => {
    const { client } = clientOver([...handshake(), PROMPT, step.expect("session/cancel", {})], { cancelTimeoutMs: 40 });
    await client.open();
    const turn = client.prompt("t1", "go");
    await Bun.sleep(20);
    client.cancel("t1");
    expect((await turn).kind).toBe("lost");
    expect(client.state.phase).toBe(AcpSessionPhase.Closed);
  });

  test.each([
    ["not advertised: a new session and an honest note", false],
    ["advertised: session/load is used", true],
  ])("resume %s", async (_n, loadSession) => {
    const load = loadSession
      ? [step.expect("session/load", { sessionId: "old", cwd: "/work", mcpServers: [] }, { reply: {} })]
      : [step.expect("session/new", {}, { reply: { sessionId: "sess1" } })];
    const { client } = clientOver([
      step.expect("initialize", {}, { reply: { ...INIT, agentCapabilities: { loadSession } } }),
      step.expect("authenticate", {}, { reply: {} }),
      ...load,
    ]);
    const opened = await client.open("old");
    expect(opened.resumed).toBe(loadSession);
    expect(opened.resumeNote === null).toBe(loadSession);
    await client.close();
  });

  test.each([
    ["manual", AiPermissionMode.Manual, false, false, "default", false],
    ["auto decide", AiPermissionMode.Auto, false, false, "auto", false],
    ["full access", AiPermissionMode.Bypass, false, false, "auto", true],
    ["read-only in full access", AiPermissionMode.Bypass, true, false, "default", false],
    ["progressive manual", AiPermissionMode.Manual, false, true, "default", false],
    ["progressive auto decide", AiPermissionMode.Auto, false, true, "auto", false],
    ["progressive full access", AiPermissionMode.Bypass, false, true, "auto", true],
  ])("Antigravity translates %s into session/set_mode and skip flag", async (_label, mode, readOnly, progressive, expectedMode, expectedSkip) => {
    let capturedArgv: readonly string[] = [];
    const { peer, duplex } = createScriptedAcpPeer({
      role: "agent",
      script: [
        step.expect("initialize", {}, { reply: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } }),
        step.expect("session/new", progressive ? { cwd: "/work" } : { cwd: "/work", mcpServers: [] }, { reply: { sessionId: "sess1" } }),
        step.expect("session/set_mode", { sessionId: "sess1", modeId: expectedMode }, { reply: {} }),
        PROMPT,
        chunk("ok"),
        END,
      ],
    });
    const harness = new AcpHarness({
      dialect: ANTIGRAVITY_DIALECT,
      cwd: "/work",
      clientFactory: (options) => {
        capturedArgv = options.dialect.argv;
        return AcpClient.over(duplex, options);
      },
    });
    const base = stepOf(async () => true);
    const services = {
      ...base,
      ...(progressive ? { toolset: { ...base.toolset, progressive: true } } : {}),
      ...(readOnly ? { toolAccess: AiToolAccess.Read } : {}),
      permissions: AiPermissionSettingsSchema.parse({ mode }),
    };
    const out = await collect(harness, services);
    expect(endOf(out).status).toBe("completed");
    expect(capturedArgv.includes("--dangerously-skip-permissions")).toBe(expectedSkip);
    await peer.done();
  });

  test("fs and terminal requests are answered method not found", async () => {
    const { peer, client } = clientOver([
      ...handshake(),
      PROMPT,
      { kind: "request", method: "fs/read_text_file", params: { sessionId: "sess1", path: "/x" }, error: { code: -32601 } } as PeerStep,
      { kind: "request", method: "terminal/create", params: { sessionId: "sess1", command: "ls" }, error: { code: -32601 } } as PeerStep,
      END,
    ]);
    await client.open();
    expect((await client.prompt("t1", "go")).kind).toBe("stopped");
    await peer.done();
    await client.close();
  });
});

const hostPermissionCases = [
  { dialect: ANTIGRAVITY_DIALECT, dialectLabel: "Antigravity" },
  { dialect: GROK_DIALECT, dialectLabel: "Grok" },
].flatMap(({ dialect, dialectLabel }) => [
  { dialect, dialectLabel, server: AGHA_MCP_SERVER, tool: SKILLS_TOOL, access: AiToolAccess.Read, offered: true, allowed: true },
  { dialect, dialectLabel, server: "external", tool: SKILLS_TOOL, access: AiToolAccess.Read, offered: true, allowed: false },
  { dialect, dialectLabel, server: AGHA_MCP_SERVER, tool: BuiltinTool.Bash, access: AiToolAccess.Write, offered: true, allowed: true },
  { dialect, dialectLabel, server: AGHA_MCP_SERVER, tool: BuiltinTool.Bash, access: AiToolAccess.Write, offered: false, allowed: false },
]);
test.each(hostPermissionCases)("$dialectLabel applies host permission to $server.$tool (offered: $offered)", async ({ dialect, server, tool, access, offered, allowed }) => {
  const request = {
    sessionId: "sess1",
    toolCall: {
      toolCallId: "skill-call",
      title: "MCP tool",
      kind: "execute",
      rawInput: {
        ServerName: server,
        ToolName: tool,
        Arguments: tool === BuiltinTool.Bash ? { command: "write fixture.txt" } : { op: "load", skill_name: "test-skill" },
      },
    },
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "reject", name: "Reject", kind: "reject_once" },
    ],
  };
  const isAntigravity = dialect === ANTIGRAVITY_DIALECT;
  const { peer, duplex } = createScriptedAcpPeer({
    role: "agent",
    script: [
      step.expect("initialize", { protocolVersion: 1, clientCapabilities: { terminal: false } }, { reply: INIT }),
      ...(dialect.authenticateMethodId === null ? [] : [step.expect("authenticate", { methodId: dialect.authenticateMethodId }, { reply: {} })]),
      step.expect("session/new", { cwd: "/work" }, { reply: { sessionId: "sess1" } }),
      ...(isAntigravity
        ? [step.expect("session/set_mode", { sessionId: "sess1", modeId: access === AiToolAccess.Read ? "default" : "auto" }, { reply: {} })]
        : []),
      PROMPT,
      step.notify("session/update", { sessionId: "sess1", update: { sessionUpdate: "tool_call", ...request.toolCall, status: "pending" } }),
      step.request("session/request_permission", request, { result: { outcome: { outcome: "selected", optionId: allowed ? "allow" : "reject" } } }),
      step.notify("session/update", { sessionId: "sess1", update: { sessionUpdate: "tool_call_update", toolCallId: "skill-call", status: allowed ? "completed" : "failed" } }),
      END,
    ],
  });
  const harness = new AcpHarness({
    dialect,
    cwd: "/work",
    clientFactory: (options) => AcpClient.over(duplex, options),
  });
  const services = stepOf(null);
  const spec = AiToolSpecSchema.parse({
    tool: { name: tool, description: "Fixture tool", inputSchema: { type: "object" } },
    access,
  });
  const out = await collect(harness, {
    ...services,
    toolset: { ...services.toolset, specs: offered ? new Map([[tool, spec]]) : new Map(), progressive: true },
    toolAccess: access,
    permissions: AiPermissionSettingsSchema.parse({
      mode: AiPermissionMode.Bypass,
      ...(offered ? {} : { deny: [tool] }),
    }),
  });
  expect(endOf(out).status).toBe("completed");
  await peer.done();
});

import { describe, expect, it } from "bun:test";
import {
  ACP_PROTOCOL_VERSION,
  AcpAgentMethod,
  AcpAgentNotification,
  AcpClientMethod,
  AcpClientNotification,
  AcpConnection,
  AcpPermissionOptionKind,
  AcpPermissionOutcome,
  AcpRpcError,
  AcpSessionUpdateKind,
  AcpStopReason,
  createAcpPipePair,
} from "../../packages/acp/src";
import { ACP_AUTH_METHOD_ID, ACP_DEPTH_ENV, AcpExitCode, PROMPT_OPEN_MESSAGE, runAcpAgent } from "../../packages/acp-agent/src";
import { AiAgentEventKind } from "../../packages/agent/src/events/Kinds";
import { AiApprovalDuration } from "../../packages/core/src/ask/index";
import { createFakeLocal, fail } from "../../apps/agent-harness-client-sdk/src/testing";
import type { Script, StreamScript } from "../../apps/agent-harness-client-sdk/src/testing";

// The host over a fake client (scripted answers and feeds) and a plain ACP connection that plays the editor.

const SCRIPT: Script = {
  "projects.add": { id: "prj_1" },
  "sessions.create": { session: { id: "ses_1" }, timeline: {}, created: true },
  "turns.start": { request: {}, turn: { id: "trn_1", state: "pending" }, queued: false, waitingOn: null, created: true },
  "turns.cancel": {},
  "turns.answer": { held: true, requestId: null },
  "sessions.get": { session: { id: "ses_1" } },
  "sessions.transcript": { timeline: {}, items: [], nextCursor: null },
  "sessions.settings.get": { settings: { effective: {} } },
  "sessions.settings.update": { settings: {}, changed: true },
  "mcp.session_servers.attach": { items: [], nextCursor: null },
  "mcp.session_servers.detach": { removed: [] },
  "commands.list": { items: [], nextCursor: null },
  "skills.list": { items: [], nextCursor: null },
};

type Gate = Promise<unknown>;
type FeedStep = Record<string, unknown> | Gate;

/** A feed: the events in order, a promise is waited for, and with `hold` the feed stays open until the follow is aborted. */
function feedOf(steps: readonly FeedStep[], hold = false): NonNullable<StreamScript["turns.follow"]> {
  return (_params, request) =>
    (async function* () {
      let seq = 0;
      for (const step of steps) {
        if (step instanceof Promise) {
          await step;
          continue;
        }
        seq += 1;
        yield { cursor: String(seq), event: { v: 1, c: "commit", e: { seq, ...step } } };
      }
      if (hold) {
        await new Promise<void>((resolve) => request.signal?.addEventListener("abort", () => resolve(), { once: true }));
      }
    })();
}

const gate = (): { promise: Promise<void>; open: () => void } => {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
};

const delta = (text: string) => ({ kind: AiAgentEventKind.ModelDelta, delta: { kind: "text", text } });
const ended = (state: string) => ({ kind: AiAgentEventKind.TurnEnded, state });
const approval = { kind: AiAgentEventKind.ToolApprovalRequested, askId: "approve:tu1", call: { name: "bash", toolUseId: "tu1", input: { command: "ls" } } };

const SETUP_KINDS: ReadonlySet<string> = new Set([AcpSessionUpdateKind.AvailableCommandsUpdate, AcpSessionUpdateKind.CurrentModeUpdate]);

type Boot = {
  readonly script?: Script;
  readonly streams?: StreamScript;
  readonly env?: Record<string, string>;
  readonly signal?: AbortSignal;
  readonly permission?: (params: unknown) => unknown;
};

function boot(options: Boot = {}) {
  const fake = createFakeLocal({ ...SCRIPT, ...options.script }, options.streams ?? {});
  const [agentEnd, editorEnd] = createAcpPipePair();
  const editor = new AcpConnection(editorEnd);
  const updates: { sessionId: string; update: { sessionUpdate: string } }[] = [];
  /** The session setup updates (commands, mode): kept apart so a turn's updates can be counted. */
  const setup: { sessionId: string; update: Record<string, unknown> & { sessionUpdate: string } }[] = [];
  const asked: unknown[] = [];
  const notes: string[] = [];
  editor.onNotification(AcpClientNotification.SessionUpdate, (params) => {
    const item = params as (typeof setup)[number];
    (SETUP_KINDS.has(item.update.sessionUpdate) ? setup : updates).push(item as never);
  });
  editor.onRequest(AcpClientMethod.SessionRequestPermission, (params) => {
    asked.push(params);
    return options.permission?.(params);
  });
  const exit = runAcpAgent({
    client: fake.client,
    duplex: agentEnd,
    cwd: "/work",
    env: options.env ?? {},
    note: (text) => void notes.push(text),
    version: "1.0.0",
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const session = async (): Promise<string> => {
    await editor.request(AcpAgentMethod.Initialize, { protocolVersion: ACP_PROTOCOL_VERSION });
    return ((await editor.request(AcpAgentMethod.SessionNew, { cwd: "/work/app", mcpServers: [] })) as { sessionId: string }).sessionId;
  };
  const prompt = (sessionId: string, text = "hi") => editor.request<{ stopReason: string }>(AcpAgentMethod.SessionPrompt, { sessionId, prompt: [{ type: "text", text }] });
  const callsOf = (method: string) => fake.calls.filter((call) => call.method === method);
  return { fake, editor, updates, setup, asked, notes, exit, session, prompt, callsOf };
}

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let waited = 0; !condition(); waited += 5) {
    if (waited > 2000) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const select = (optionId: string) => ({ outcome: { outcome: AcpPermissionOutcome.Selected, optionId } });

describe("runAcpAgent: initialize and authenticate", () => {
  it("answers the version and advertises only what is true", async () => {
    const h = boot();
    const result = (await h.editor.request(AcpAgentMethod.Initialize, { protocolVersion: ACP_PROTOCOL_VERSION })) as Record<string, any>;
    expect(result.protocolVersion).toBe(ACP_PROTOCOL_VERSION);
    expect(result.agentInfo).toMatchObject({ name: "agha", version: "1.0.0" });
    expect(result.agentCapabilities.loadSession).toBe(true);
    expect(result.agentCapabilities.mcpCapabilities).toEqual({ http: true, sse: false });
    expect(result.agentCapabilities.promptCapabilities).toEqual({ image: false, audio: false, embeddedContext: false });
    expect(result.authMethods).toMatchObject([{ id: ACP_AUTH_METHOD_ID, type: "agent" }]);
    h.editor.close();
    expect(await h.exit).toBe(AcpExitCode.Ok);
  });

  it.each([
    ["the listed method", ACP_AUTH_METHOD_ID, true],
    ["an unknown method", "oauth", false],
  ] as const)("authenticate with %s", async (_label, methodId, ok) => {
    const h = boot();
    const answer = h.editor.request(AcpAgentMethod.Authenticate, { methodId });
    if (ok) {
      expect(await answer).toEqual({});
    } else {
      await expect(answer).rejects.toBeInstanceOf(AcpRpcError);
    }
    h.editor.close();
    await h.exit;
  });
});

describe("runAcpAgent: session/new", () => {
  it("makes the project of the cwd and a session in it", async () => {
    const h = boot();
    expect(await h.session()).toBe("ses_1");
    expect(h.callsOf("projects.add")[0]!.params).toMatchObject({ path: "/work/app" });
    expect(h.callsOf("sessions.create")[0]!.params).toMatchObject({ project: "prj_1", session_type: "chat" });
    h.editor.close();
    await h.exit;
  });

  it.each([
    ["a missing cwd", { mcpServers: [] }],
    ["a client without a cwd string", { cwd: 4, mcpServers: [] }],
  ])("refuses %s", async (_label, params) => {
    const h = boot();
    await expect(h.editor.request(AcpAgentMethod.SessionNew, params)).rejects.toBeInstanceOf(AcpRpcError);
    expect(h.callsOf("sessions.create")).toEqual([]);
    h.editor.close();
    await h.exit;
  });

  it("a server error is a JSON-RPC error with its message", async () => {
    const h = boot({ script: { "sessions.create": fail("project_not_found", "No such project") } });
    await expect(h.editor.request(AcpAgentMethod.SessionNew, { cwd: "/work/app", mcpServers: [] })).rejects.toThrow("No such project");
    h.editor.close();
    await h.exit;
  });
});

const mode = (value: string) => ({ settings: { effective: { agent: { permissions: { mode: value } } } } });
const MODE_IDS = ["manual", "auto", "bypass_permissions", "autonomous"];

describe("runAcpAgent: client MCP servers", () => {
  const SERVERS = [
    { name: "fs", command: "srv", args: ["--x"], env: [{ name: "TOKEN", value: "secret-value" }] },
    { type: "sse", name: "live", url: "https://x.test/sse", headers: [] },
  ];
  const open = async (h: ReturnType<typeof boot>, mcpServers: unknown[] = SERVERS) => {
    await h.editor.request(AcpAgentMethod.Initialize, { protocolVersion: ACP_PROTOCOL_VERSION });
    return ((await h.editor.request(AcpAgentMethod.SessionNew, { cwd: "/work/app", mcpServers })) as { sessionId: string }).sessionId;
  };

  it("session/new attaches the supported servers once, and closing standard input detaches them", async () => {
    const h = boot();
    const id = await open(h);
    const attach = h.callsOf("mcp.session_servers.attach");
    expect(attach).toHaveLength(1);
    expect(attach[0]!.params).toEqual({ session_id: id, servers: [{ name: "fs", command: "srv", args: ["--x"], env: { TOKEN: "secret-value" } }] });
    expect(h.notes.some((note) => note.includes("live: sse is not supported"))).toBe(true);
    expect(h.callsOf("mcp.session_servers.detach")).toEqual([]);
    h.editor.close();
    await h.exit;
    expect(h.callsOf("mcp.session_servers.detach").map((c) => c.params)).toEqual([{ session_id: id }]);
    expect(h.notes.join("\n")).not.toContain("secret-value");
  });

  it("no servers: no call at all, at the start or at the end", async () => {
    const h = boot();
    await open(h, []);
    h.editor.close();
    await h.exit;
    expect(h.callsOf("mcp.session_servers.attach")).toEqual([]);
    expect(h.callsOf("mcp.session_servers.detach")).toEqual([]);
  });

  it("a failed attach is a note and the session is still made", async () => {
    const h = boot({ script: { "mcp.session_servers.attach": fail("mcp_server_invalid", "bad command") } });
    expect(await open(h)).toBe("ses_1");
    expect(h.notes.some((note) => note.includes("attaching the servers") && note.includes("bad command"))).toBe(true);
    h.editor.close();
    await h.exit;
  });

  it("session/load detaches what the session had, then attaches the new list", async () => {
    const h = boot();
    const id = await open(h);
    await h.editor.request(AcpAgentMethod.SessionLoad, { sessionId: id, cwd: "/work/app", mcpServers: [SERVERS[0]] });
    expect(h.fake.calls.map((c) => c.method).filter((m) => m.startsWith("mcp."))).toEqual(["mcp.session_servers.attach", "mcp.session_servers.detach", "mcp.session_servers.attach"]);
    h.editor.close();
    await h.exit;
    expect(h.callsOf("mcp.session_servers.detach")).toHaveLength(2);
  });
});

describe("runAcpAgent: session/load", () => {
  const load = (h: ReturnType<typeof boot>, sessionId = "ses_1") => h.editor.request<{ modes: { currentModeId: string; availableModes: { id: string }[] } }>(AcpAgentMethod.SessionLoad, { sessionId, cwd: "/work/app", mcpServers: [] });
  const stored = {
    turn: { id: "trn_1" },
    messages: [
      { sequence: 1, message: { role: "user", content: [{ kind: "text", text: "hi" }] } },
      { sequence: 2, message: { role: "assistant", content: [{ kind: "text", text: "hello" }] } },
    ],
    toolCalls: [],
  };

  it("replays the whole transcript, then answers the modes, and the session takes a prompt", async () => {
    const h = boot({ script: { "sessions.transcript": { timeline: {}, items: [stored], nextCursor: null }, "sessions.settings.get": mode("auto") }, streams: { "turns.follow": feedOf([delta("a"), ended("completed")]) } });
    await h.editor.request(AcpAgentMethod.Initialize, { protocolVersion: ACP_PROTOCOL_VERSION });
    const seenAtAnswer: number[] = [];
    const result = await load(h).then((r) => (seenAtAnswer.push(h.updates.length), r));
    expect(h.updates.map((u) => u.update.sessionUpdate)).toEqual([AcpSessionUpdateKind.UserMessageChunk, AcpSessionUpdateKind.AgentMessageChunk]);
    expect(seenAtAnswer).toEqual([2]);
    expect(result.modes).toMatchObject({ currentModeId: "auto" });
    expect(result.modes.availableModes.map((m) => m.id)).toEqual(MODE_IDS);
    expect((await h.prompt("ses_1")).stopReason).toBe(AcpStopReason.EndTurn);
    h.editor.close();
    await h.exit;
  });

  it("follows next_cursor until it is null", async () => {
    const pages = [{ timeline: {}, items: [stored], nextCursor: "1" }, { timeline: {}, items: [stored], nextCursor: null }];
    const h = boot({ script: { "sessions.transcript": () => pages.shift()! } });
    await load(h);
    expect(h.callsOf("sessions.transcript").map((c) => c.params.cursor)).toEqual([undefined, "1"]);
    expect(h.updates).toHaveLength(4);
    h.editor.close();
    await h.exit;
  });

  it("an unknown session is an invalid params error, with nothing replayed", async () => {
    const h = boot({ script: { "sessions.get": fail("session_not_found", "No such session") } });
    await expect(load(h, "ses_x")).rejects.toMatchObject({ code: -32602 });
    expect(h.callsOf("sessions.transcript")).toEqual([]);
    h.editor.close();
    await h.exit;
  });

  it.each([
    ["no session id", { cwd: "/work", mcpServers: [] }],
    ["no cwd", { sessionId: "ses_1", mcpServers: [] }],
  ])("refuses %s", async (_label, params) => {
    const h = boot();
    await expect(h.editor.request(AcpAgentMethod.SessionLoad, params)).rejects.toMatchObject({ code: -32602 });
    expect(h.callsOf("sessions.get")).toEqual([]);
    h.editor.close();
    await h.exit;
  });

  it("is refused while the session has an open prompt", async () => {
    const h = boot({ streams: { "turns.follow": feedOf([delta("a")], true) } });
    const id = await h.session();
    void h.prompt(id).catch(() => undefined);
    await until(() => h.updates.length === 1, "the first update");
    await expect(load(h, id)).rejects.toThrow("prompt open");
    expect(h.callsOf("sessions.transcript")).toEqual([]);
    h.editor.close();
    await h.exit;
  });

  it("a live idle session is replayed again and kept", async () => {
    const h = boot({ script: { "sessions.transcript": { timeline: {}, items: [stored], nextCursor: null } }, streams: { "turns.follow": feedOf([ended("completed")]) } });
    const id = await h.session();
    await load(h, id);
    expect(h.updates).toHaveLength(2);
    expect((await h.prompt(id)).stopReason).toBe(AcpStopReason.EndTurn);
    h.editor.close();
    await h.exit;
  });
});

describe("runAcpAgent: modes", () => {
  it.each([
    ["no mode set", { settings: { effective: {} } }, "manual"],
    ["a mode set", mode("bypass_permissions"), "bypass_permissions"],
    ["the older autonomous flag", { settings: { effective: { agent: { permissions: { autonomous: true } } } } }, "autonomous"],
    ["a failed read", fail("internal", "down"), "manual"],
  ] as const)("session/new reports the current mode: %s", async (_label, settings, expected) => {
    const h = boot({ script: { "sessions.settings.get": settings } });
    await h.editor.request(AcpAgentMethod.Initialize, { protocolVersion: ACP_PROTOCOL_VERSION });
    const result = (await h.editor.request(AcpAgentMethod.SessionNew, { cwd: "/work/app", mcpServers: [] })) as { modes: { currentModeId: string; availableModes: unknown[] } };
    expect(result.modes.currentModeId).toBe(expected);
    expect(result.modes.availableModes).toHaveLength(4);
    h.editor.close();
    await h.exit;
  });

  it.each(MODE_IDS)("set_mode %s writes the session's permission mode and sends current_mode_update", async (modeId) => {
    const h = boot();
    const id = await h.session();
    expect(await h.editor.request(AcpAgentMethod.SessionSetMode, { sessionId: id, modeId })).toEqual({});
    expect(h.callsOf("sessions.settings.update")[0]!.params).toMatchObject({ session_id: id, config: { agent: { permissions: { mode: modeId } } } });
    await until(() => h.setup.some((u) => u.update.sessionUpdate === AcpSessionUpdateKind.CurrentModeUpdate), "current_mode_update");
    expect(h.setup.find((u) => u.update.sessionUpdate === AcpSessionUpdateKind.CurrentModeUpdate)!.update.currentModeId).toBe(modeId);
    h.editor.close();
    await h.exit;
  });

  it.each([
    ["an unknown mode", { modeId: "yolo" }],
    ["no mode", {}],
  ])("set_mode with %s is invalid params and writes nothing", async (_label, extra) => {
    const h = boot();
    const id = await h.session();
    await expect(h.editor.request(AcpAgentMethod.SessionSetMode, { sessionId: id, ...extra })).rejects.toMatchObject({ code: -32602 });
    expect(h.callsOf("sessions.settings.update")).toEqual([]);
    h.editor.close();
    await h.exit;
  });

  it("a refused write (a widening) is an error and no mode update is sent", async () => {
    const h = boot({ script: { "sessions.settings.update": fail("session_settings_forbidden", "Not allowed") } });
    const id = await h.session();
    await expect(h.editor.request(AcpAgentMethod.SessionSetMode, { sessionId: id, modeId: "bypass_permissions" })).rejects.toThrow("Not allowed");
    h.editor.close();
    await h.exit;
    expect(h.setup.filter((u) => u.update.sessionUpdate === AcpSessionUpdateKind.CurrentModeUpdate)).toEqual([]);
  });
});

describe("runAcpAgent: available commands", () => {
  const command = { name: "review", description: "Review", enabled: true, allowed: true, arguments: [], argumentHint: "<pr>" };
  const skill = { name: "plan", description: "Plan", inputs: [] };
  const commandsOf = (h: ReturnType<typeof boot>) => h.setup.filter((u) => u.update.sessionUpdate === AcpSessionUpdateKind.AvailableCommandsUpdate).map((u) => u.update.availableCommands);

  it.each([
    ["both lists", {}, [{ name: "cmd:review", description: "Review", input: { hint: "<pr>" } }, { name: "skill:plan", description: "Plan" }]],
    ["commands.list fails", { "commands.list": fail("internal", "down") }, [{ name: "skill:plan", description: "Plan" }]],
    ["both fail", { "commands.list": fail("internal", "down"), "skills.list": fail("internal", "down") }, []],
  ] as const)("session/new sends one update after the response: %s", async (_label, failing, expected) => {
    const h = boot({ script: { "commands.list": { items: [command], nextCursor: null }, "skills.list": { items: [skill], nextCursor: null }, ...failing } });
    const id = await h.session();
    expect(id).toBe("ses_1");
    await until(() => commandsOf(h).length === 1, "the commands update");
    expect(commandsOf(h)[0]).toEqual(expected as never);
    expect(h.callsOf("commands.list")[0]!.params).toMatchObject({ session_id: "ses_1" });
    h.editor.close();
    await h.exit;
    if (Object.keys(failing).length > 0) {
      expect(h.notes.some((n) => n.includes("failed"))).toBe(true);
    }
  });

  it("session/load sends them too", async () => {
    const h = boot({ script: { "skills.list": { items: [skill], nextCursor: null } } });
    await h.editor.request(AcpAgentMethod.SessionLoad, { sessionId: "ses_1", cwd: "/work", mcpServers: [] });
    await until(() => commandsOf(h).length === 1, "the commands update");
    h.editor.close();
    await h.exit;
  });
});

describe("runAcpAgent: session/prompt", () => {
  it("streams the text and the tool call in order, then answers end_turn", async () => {
    const tool = { kind: AiAgentEventKind.ToolStarted, call: { name: "bash", toolUseId: "tu1", input: {}, state: "running" } };
    const h = boot({ streams: { "turns.follow": feedOf([{ kind: AiAgentEventKind.TurnStarted }, delta("Hel"), delta("lo"), tool, ended("completed")]) } });
    const id = await h.session();
    expect(await h.prompt(id, "say hi")).toEqual({ stopReason: AcpStopReason.EndTurn });
    expect(h.updates.map((u) => u.update.sessionUpdate)).toEqual([AcpSessionUpdateKind.AgentMessageChunk, AcpSessionUpdateKind.AgentMessageChunk, AcpSessionUpdateKind.ToolCall]);
    expect(h.updates.every((u) => u.sessionId === "ses_1")).toBe(true);
    expect(h.callsOf("turns.start")[0]!.params).toMatchObject({ session_id: "ses_1", message: "say hi" });
    h.editor.close();
    await h.exit;
  });

  it.each([
    ["canceled", AcpStopReason.Cancelled],
    ["exhausted", AcpStopReason.MaxTurnRequests],
  ] as const)("a turn that ends %s answers %s", async (state, stopReason) => {
    const h = boot({ streams: { "turns.follow": feedOf([ended(state)]) } });
    expect(await h.prompt(await h.session())).toEqual({ stopReason });
    h.editor.close();
    await h.exit;
  });

  it("a feed that ends with no turn.ended is settled from the turn record", async () => {
    const h = boot({ streams: { "turns.follow": feedOf([delta("x")]) }, script: { "turns.get": { turn: { id: "trn_1", state: "final_answer" }, messages: [], toolCalls: [] } } });
    expect(await h.prompt(await h.session())).toEqual({ stopReason: AcpStopReason.EndTurn });
    h.editor.close();
    await h.exit;
  });

  it("a failed turn is a JSON-RPC error", async () => {
    const h = boot({ streams: { "turns.follow": feedOf([{ ...ended("failed"), reason: "the model is down" }]) } });
    await expect(h.prompt(await h.session())).rejects.toThrow("the model is down");
    h.editor.close();
    await h.exit;
  });

  it("a turns.start that fails answers the prompt with its message and the session takes the next prompt", async () => {
    let calls = 0;
    const h = boot({
      script: { "turns.start": () => (++calls === 1 ? fail("session_busy", "no room") : { request: {}, turn: { id: "trn_2", state: "pending" }, queued: false, waitingOn: null, created: true }) },
      streams: { "turns.follow": feedOf([ended("completed")]) },
    });
    const id = await h.session();
    await expect(h.prompt(id)).rejects.toThrow("no room");
    expect(await h.prompt(id)).toEqual({ stopReason: AcpStopReason.EndTurn });
    h.editor.close();
    await h.exit;
  });

  it("an unknown session is an error", async () => {
    const h = boot();
    await expect(h.prompt("ses_nope")).rejects.toThrow("unknown session");
    h.editor.close();
    await h.exit;
  });

  it("a second prompt while one is open is refused and the first goes on", async () => {
    const h = boot({ streams: { "turns.follow": feedOf([delta("a")], true) } });
    const id = await h.session();
    const first = h.prompt(id);
    await until(() => h.updates.length === 1, "the first update");
    await expect(h.prompt(id, "again")).rejects.toThrow(PROMPT_OPEN_MESSAGE);
    expect(h.callsOf("turns.start")).toHaveLength(1);
    h.editor.close();
    await h.exit;
    void first.catch(() => undefined);
  });
});

describe("runAcpAgent: permissions", () => {
  it.each([
    ["allow once", AcpPermissionOptionKind.AllowOnce, true, AiApprovalDuration.Once],
    ["allow always", AcpPermissionOptionKind.AllowAlways, true, AiApprovalDuration.Session],
    ["reject once", AcpPermissionOptionKind.RejectOnce, false, AiApprovalDuration.Once],
    ["reject always", AcpPermissionOptionKind.RejectAlways, false, AiApprovalDuration.Session],
  ] as const)("a turn's own ask, %s, is answered with turns.answer", async (_label, optionId, approved, duration) => {
    const answered = gate();
    const h = boot({
      permission: () => select(optionId),
      script: { "turns.answer": () => (answered.open(), { held: true, requestId: null }) },
      streams: { "turns.follow": feedOf([approval, answered.promise, ended("completed")]) },
    });
    const id = await h.session();
    expect(await h.prompt(id)).toEqual({ stopReason: AcpStopReason.EndTurn });
    expect(h.asked).toMatchObject([{ sessionId: id, toolCall: { toolCallId: "tu1", title: "bash" } }]);
    expect(h.callsOf("turns.answer")[0]!.params).toMatchObject({ session_id: id, turn_id: "trn_1", ask_id: "approve:tu1", approved, duration });
    h.editor.close();
    await h.exit;
  });

  it("a cancelled permission is a refusal, once", async () => {
    const answered = gate();
    const h = boot({
      permission: () => ({ outcome: { outcome: AcpPermissionOutcome.Cancelled } }),
      script: { "turns.answer": () => (answered.open(), { held: true, requestId: null }) },
      streams: { "turns.follow": feedOf([approval, answered.promise, ended("completed")]) },
    });
    await h.prompt(await h.session());
    expect(h.callsOf("turns.answer")[0]!.params).toMatchObject({ approved: false, duration: AiApprovalDuration.Once });
    h.editor.close();
    await h.exit;
  });

  it("a sub-agent's stored ask is answered with approvals.answer", async () => {
    const answered = gate();
    const stored = { change: "raised", approval: { askId: "approve:sub1", raisedSessionId: "ses_child", tool: "bash", title: "bash", input: {} } };
    const h = boot({
      permission: () => select(AcpPermissionOptionKind.AllowOnce),
      script: { "approvals.answer": () => (answered.open(), {}) },
      streams: {
        "turns.follow": feedOf([{ kind: AiAgentEventKind.TurnStarted }, answered.promise, ended("completed")]),
        "approvals.watch": (_params, request) =>
          (async function* () {
            yield { cursor: "1", event: stored };
            await new Promise<void>((resolve) => request.signal?.addEventListener("abort", () => resolve(), { once: true }));
          })(),
      },
    });
    const id = await h.session();
    expect(await h.prompt(id)).toEqual({ stopReason: AcpStopReason.EndTurn });
    expect(h.callsOf("approvals.answer")[0]!.params).toMatchObject({ session_id: id, ask_id: "approve:sub1", raised_session_id: "ses_child", approved: true });
    expect(h.callsOf("turns.answer")).toEqual([]);
    h.editor.close();
    await h.exit;
  });
});

describe("runAcpAgent: cancel and close", () => {
  it("session/cancel calls turns.cancel and the prompt answers cancelled", async () => {
    const canceled = gate();
    const h = boot({
      script: { "turns.cancel": () => (canceled.open(), {}) },
      streams: { "turns.follow": feedOf([delta("a"), canceled.promise, ended("canceled")]) },
    });
    const id = await h.session();
    const open = h.prompt(id);
    await until(() => h.updates.length === 1, "the first update");
    h.editor.notify(AcpAgentNotification.SessionCancel, { sessionId: id });
    expect(await open).toEqual({ stopReason: AcpStopReason.Cancelled });
    expect(h.callsOf("turns.cancel")[0]!.params).toMatchObject({ session_id: id, turn_id: "trn_1" });
    h.editor.close();
    await h.exit;
  });

  it("closing the stream cancels the open turn and exits 0", async () => {
    const h = boot({ streams: { "turns.follow": feedOf([delta("a")], true) } });
    const id = await h.session();
    void h.prompt(id).catch(() => undefined);
    await until(() => h.updates.length === 1, "the first update");
    h.editor.close();
    expect(await h.exit).toBe(AcpExitCode.Ok);
    expect(h.callsOf("turns.cancel")[0]!.params).toMatchObject({ turn_id: "trn_1" });
  });

  it("the abort signal acts like the stream closing", async () => {
    const abort = new AbortController();
    const h = boot({ signal: abort.signal, streams: { "turns.follow": feedOf([delta("a")], true) } });
    const id = await h.session();
    void h.prompt(id).catch(() => undefined);
    await until(() => h.updates.length === 1, "the first update");
    abort.abort();
    expect(await h.exit).toBe(AcpExitCode.Ok);
    expect(h.callsOf("turns.cancel")).toHaveLength(1);
  });
});

describe("runAcpAgent: depth guard", () => {
  it.each([
    ["no depth", undefined, AcpExitCode.Ok],
    ["depth 2", "2", AcpExitCode.Ok],
    ["depth 3", "3", AcpExitCode.DepthRefused],
    ["depth 9", "9", AcpExitCode.DepthRefused],
  ] as const)("%s", async (_label, depth, code) => {
    const h = boot({ env: depth === undefined ? {} : { [ACP_DEPTH_ENV]: depth } });
    if (code === AcpExitCode.Ok) {
      h.editor.close();
    }
    expect(await h.exit).toBe(code);
    expect(h.notes.some((note) => note.includes(ACP_DEPTH_ENV))).toBe(code === AcpExitCode.DepthRefused);
  });
});

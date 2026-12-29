import { describe, expect, test } from "bun:test";
import { AcpContentBlockType, type AcpPromptParams } from "@agent-harness/acp";
import { startServing } from "@agent-harness/agent/tools/Serve";
import { AiMessageSchema } from "@agent-harness/core/Messages";
import { AiRole, storedFileBytesPart, storedFileTextPart, type IAiFileResolver } from "@agent-harness/core";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { AGHA_MCP_SERVER } from "@agent-harness/core/McpNames";
import { AiSteering, aiSteer } from "@agent-harness/agent/engine/Steering";
import { AiAgentCommandName, AiPermissionMode, AiSteerDeliveryUncertainty, AiToolAccess, BuiltinTool } from "@agent-harness/agent";
import type { AiSteer, IAiCancelView, IAiSteerDelivery, IAiSteerDeliveryAttempt } from "@agent-harness/agent";
import { SKILLS_TOOL } from "@agent-harness/agent/SkillsTool";
import { AiToolSpecSchema } from "@agent-harness/agent/tools/Contract";
import { AiPermissionSettingsSchema } from "@agent-harness/agent/tools/Permissions";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import type { IAiHarnessServices } from "@agent-harness/agent/harness/Services";
import type { AiHarnessSignal } from "@agent-harness/agent/harness/Signals";
import { createScriptedAcpPeer, step, type PeerStep } from "../../packages/acp/src/testing";
import { ANTIGRAVITY_DIALECT, AcpClient, AcpHarness, AcpSessionPhase, GROK_DIALECT, type AcpClientOptions, type AcpDialect } from "@agent-harness/harnesses";
import { agentContext, user as userMessage } from "../agent/EngineSupport";

const INIT = { protocolVersion: 1, agentCapabilities: { loadSession: false }, authMethods: [{ id: "cached_token", name: "Cached token" }] };
const handshake = (init: unknown = INIT): PeerStep[] => [
  step.expect("initialize", { protocolVersion: 1, clientCapabilities: { terminal: false } }, { reply: init }),
  step.expect("authenticate", { methodId: "cached_token" }, { reply: {} }),
  step.expect("session/new", { cwd: "/work", mcpServers: [] }, { reply: { sessionId: "sess1" } }),
];
const chunk = (text: string, messageId?: string) =>
  step.notify("session/update", {
    sessionId: "sess1",
    update: {
      sessionUpdate: "agent_message_chunk",
      ...(messageId === undefined ? {} : { messageId }),
      content: { type: "text", text },
    },
  });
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

const ACP_STEERING_DIALECTS: readonly { readonly name: string; readonly dialect: AcpDialect }[] = [
  { name: "Antigravity", dialect: ANTIGRAVITY_DIALECT },
  { name: "Grok", dialect: GROK_DIALECT },
];

function dialectOpen(dialect: AcpDialect): PeerStep[] {
  if (dialect === GROK_DIALECT) return handshake();
  return [
    step.expect("initialize", { protocolVersion: 1, clientCapabilities: { terminal: false } }, { reply: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } }),
    step.expect("session/new", { cwd: "/work", mcpServers: [] }, { reply: { sessionId: "sess1" } }),
    step.expect("session/set_mode", { sessionId: "sess1", modeId: "default" }, { reply: {} }),
  ];
}

function dialectHarness(dialect: AcpDialect, script: PeerStep[]) {
  const { peer, duplex } = createScriptedAcpPeer({ role: "agent", script });
  const harness = new AcpHarness({
    dialect,
    cwd: "/work",
    clientFactory: (options) => AcpClient.over(duplex, options),
  });
  return { peer, harness };
}

type SeenRequest = { readonly method: string; readonly params?: unknown };

const seenRequests = (peer: { readonly received: readonly unknown[] }, method: string): SeenRequest[] =>
  peer.received.filter(
    (message): message is SeenRequest =>
      typeof message === "object" && message !== null && "method" in message && (message as SeenRequest).method === method,
  );

const promptsOf = (peer: { readonly received: readonly unknown[] }) =>
  seenRequests(peer, "session/prompt").map((request) => {
    const params = request.params as { sessionId?: string; prompt?: { text?: string }[] } | undefined;
    return { sessionId: params?.sessionId, text: (params?.prompt ?? []).map((part) => part.text ?? "").join("") };
  });

const deltaTexts = (signals: readonly AiHarnessSignal[]): string[] =>
  signals.flatMap((signal) => {
    if (signal.signal !== "model_delta" || signal.delta.kind !== "text") return [];
    return [signal.delta.text];
  });

const FakeDeliveryState = {
  Reserved: "reserved",
  Awaiting: "awaiting",
  Accepted: "accepted",
  Released: "released",
  Uncertain: "uncertain",
} as const;
type FakeDeliveryState = (typeof FakeDeliveryState)[keyof typeof FakeDeliveryState];

type FakeAttemptRecord = {
  readonly steer: AiSteer;
  readonly requestId: string;
  readonly attemptId: string;
  readonly turnId: string;
  readonly owner: string;
  state: FakeDeliveryState;
  uncertainty: AiSteerDeliveryUncertainty | null;
  receipt: string | null;
  readonly calls: string[];
};

type FakeDeliveryOptions = {
  reserve?: (steer: AiSteer, index: number) => boolean | void | Promise<boolean | void>;
  beginWrite?: (record: FakeAttemptRecord, receipt?: string | null) => boolean | void | Promise<boolean | void>;
  accept?: (record: FakeAttemptRecord, receipt?: string | null) => boolean | void | Promise<boolean | void>;
  release?: (record: FakeAttemptRecord) => boolean | void | Promise<boolean | void>;
  uncertain?: (record: FakeAttemptRecord, cause: AiSteerDeliveryUncertainty) => boolean | void | Promise<boolean | void>;
};

class FakeSteerDelivery implements IAiSteerDelivery {
  readonly calls: string[] = [];

  readonly attempts: FakeAttemptRecord[] = [];

  private sequence = 0;

  constructor(private readonly options: FakeDeliveryOptions = {}) {}

  async reserve(steer: AiSteer): Promise<IAiSteerDeliveryAttempt | null> {
    const index = this.sequence++;
    const ref = steer.ref ?? "";
    this.calls.push(`reserve:${ref}`);
    const answer = await this.options.reserve?.(steer, index);
    if (answer === false) return null;
    const record: FakeAttemptRecord = {
      steer,
      requestId: ref,
      attemptId: `attempt-${index + 1}`,
      turnId: "turn1",
      owner: "tester",
      state: FakeDeliveryState.Reserved,
      uncertainty: null,
      receipt: null,
      calls: [],
    };
    this.attempts.push(record);
    return {
      requestId: record.requestId,
      attemptId: record.attemptId,
      turnId: record.turnId,
      owner: record.owner,
      beginWrite: async (receipt) => {
        record.calls.push("beginWrite");
        this.calls.push(`beginWrite:${ref}`);
        const allowed = await this.options.beginWrite?.(record, receipt);
        if (record.state !== FakeDeliveryState.Reserved || allowed === false) return false;
        record.state = FakeDeliveryState.Awaiting;
        record.receipt = receipt ?? null;
        return true;
      },
      receipt: async (receipt) => {
        record.calls.push("receipt");
        this.calls.push(`receipt:${ref}:${receipt}`);
        if (record.state !== FakeDeliveryState.Awaiting || record.receipt !== null || receipt === "") return false;
        record.receipt = receipt;
        return true;
      },
      accept: async (receipt) => {
        record.calls.push("accept");
        this.calls.push(`accept:${ref}`);
        const allowed = await this.options.accept?.(record, receipt);
        if (record.state !== FakeDeliveryState.Awaiting || allowed === false) return false;
        record.state = FakeDeliveryState.Accepted;
        if (receipt !== undefined) record.receipt = receipt;
        return true;
      },
      release: async () => {
        record.calls.push("release");
        this.calls.push(`release:${ref}`);
        const allowed = await this.options.release?.(record);
        if ((record.state !== FakeDeliveryState.Reserved && record.state !== FakeDeliveryState.Awaiting) || allowed === false) {
          return false;
        }
        record.state = FakeDeliveryState.Released;
        return true;
      },
      uncertain: async (cause) => {
        record.calls.push("uncertain");
        this.calls.push(`uncertain:${ref}:${cause}`);
        const allowed = await this.options.uncertain?.(record, cause);
        if ((record.state !== FakeDeliveryState.Reserved && record.state !== FakeDeliveryState.Awaiting) || allowed === false) {
          return false;
        }
        record.state = FakeDeliveryState.Uncertain;
        record.uncertainty = cause;
        return true;
      },
    };
  }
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
    serveTools: startServing,
    tools: null,
  }) as unknown as IAiHarnessServices;

async function collect(harness: AcpHarness, services: IAiHarnessServices): Promise<AiHarnessSignal[]> {
  const out: AiHarnessSignal[] = [];
  for await (const signal of harness.signals(context, services)) out.push(signal);
  return out;
}

function stoppable() {
  let requested: string | null = null;
  const waiters: ((reason: string) => void)[] = [];
  const view: IAiCancelView = {
    get requested() {
      return requested;
    },
    wait: () =>
      requested !== null
        ? Promise.resolve(requested)
        : new Promise<string>((resolve) => {
            waiters.push(resolve);
          }),
  };
  return {
    view,
    stop(reason: string): boolean {
      if (requested !== null) return false;
      requested = reason;
      for (const wake of waiters.splice(0)) wake(reason);
      return true;
    },
  };
}

const injectSteer = (text: string, options: { interrupt?: boolean; ref?: string } = {}) =>
  aiSteer(AiAgentCommandName.Inject, userMessage(`u-${options.ref ?? text}`, text), options);
const kinds = (signals: readonly AiHarnessSignal[]) => signals.map((s) => s.signal);
const endOf = (signals: readonly AiHarnessSignal[]) => signals.at(-1) as Extract<AiHarnessSignal, { signal: "harness_end" }>;

test.each([
  { accepted: true, words: 120_000, includesOld: true },
  { accepted: false, words: 120_000, includesOld: true },
  { accepted: true, words: 190_000, includesOld: true },
  { accepted: false, words: 190_000, includesOld: false },
])("Antigravity replay with model selection accepted=$accepted and $words words", async ({ accepted, words, includesOld }) => {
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
  // The o200k tokenizer counts each " word" as a token: 120k words fit the
  // unknown-model hard limit (200,000 less the reply and the reserve); 190k exceed it but fit the
  // accepted Gemini window (1,048,576).
  const previous = userMessage("old", "Earlier detail. " + "word ".repeat(words));
  const base = agentContext([previous, userMessage("now", "Current request.")], { turnLength: 1 });
  const replay = { ...base, settings: { ...base.settings, operations: { compaction: { operations: { context: { options: { replay_history: true } } } } } } };
  const signals: AiHarnessSignal[] = [];
  for await (const signal of harness.signals(replay, stepOf(async () => false))) signals.push(signal);
  expect(endOf(signals).status).toBe("completed");
  await peer.done();
  const prompt = peer.received.find((message) => "method" in message && message.method === "session/prompt");
  expect(JSON.stringify(prompt).includes("Earlier detail.")).toBe(includesOld);
  expect(JSON.stringify(prompt)).toContain("Current request.");
});

test.each([true, false])("image delivery follows negotiated ACP support (%s)", async image => {
  const { peer, harness } = harnessOver([...handshake({ ...INIT, agentCapabilities: { promptCapabilities: { image } } }), PROMPT, END]);
  const message = AiMessageSchema.parse({ id: "u1", role: AiRole.USER, content: [
    { kind: "text", text: "describe [Image](image:shot)" },
    { kind: "file", mediaType: "image/png", name: "shot.png", source: { kind: "stored_file", fileId: "shot", sha256: "b".repeat(64) } },
  ] });
  const files: IAiFileResolver = {
    async resolve(ref, caps) {
      if (!caps.input.modalities.has("image")) throw new Error("unsupported image");
      return storedFileBytesPart(ref, new Uint8Array([1, 2, 3]));
    },
  };
  const ctx = agentContext([message], { turnLength: 1 });
  for await (const _ of harness.signals(ctx, { ...stepOf(async () => false), files })) {}
  await peer.done();
  const request = peer.received.find(m => "method" in m && m.method === "session/prompt") as { params: AcpPromptParams };
  const blocks = request.params.prompt;
  const first = blocks[0];
  expect(first?.type === AcpContentBlockType.Text ? first.text : undefined).toContain(image ? "describe Image" : "unsupported image");
  expect(blocks[1]).toEqual(image ? { type: AcpContentBlockType.Image, mimeType: "image/png", data: "AQID" } : undefined);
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

test.each(ACP_STEERING_DIALECTS)("$name: a background update cannot reopen a cancelled ACP prompt", async ({ dialect }) => {
  const { peer, harness } = dialectHarness(dialect, [...dialectOpen(dialect), PROMPT, chunk("working"), step.reply({ stopReason: "cancelled" }, "p")]);
  const steering = new AiSteering();
  const steer = aiSteer(AiAgentCommandName.Inject, userMessage("u2"), { interrupt: false });
  steering.submit(steer);
  const out = await collect(harness, { ...stepOf(async () => true), steering });
  await peer.done();
  expect(endOf(out).status).toBe("canceled");
  expect(seenRequests(peer, "session/cancel")).toEqual([]);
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
    expect(kinds(out)).toEqual(["harness_reported", "model_started", "model_delta", "model_delta", "model_finished", "harness_reported", "harness_end"]);
    expect(endOf(out).status).toBe("completed");
    expect(harness.sessionId).toBe("sess1");
    await peer.done();
  });

  test("tool call allowed: asked, decided yes, started, ended, and allow_once chosen", async () => {
    const { peer, harness } = harnessOver([...handshake(), PROMPT, toolCall("edit"), permission("ao"), toolDone, END]);
    const out = await collect(harness, stepOf(async () => true));
    expect(kinds(out)).toEqual(["harness_reported", "model_started", "model_finished", "approval_asked", "approval_decided", "tool_started", "tool_ended", "harness_reported", "harness_end"]);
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

test.each([
  { loadSession: false, changedCwd: false },
  { loadSession: true, changedCwd: false },
  { loadSession: true, changedCwd: true },
])("ACP reports exact active identity before prompting (load=$loadSession, cwd changed=$changedCwd)", async ({ loadSession, changedCwd }) => {
  const resumed = loadSession && !changedCwd;
  const sessionId = resumed ? "native-old" : "native-new";
  const { peer, duplex } = createScriptedAcpPeer({ role: "agent", script: [
    step.expect("initialize", {}, { reply: { ...INIT, agentCapabilities: { loadSession } } }),
    step.expect("authenticate", {}, { reply: {} }),
    resumed
      ? step.expect("session/load", { sessionId, cwd: "/work", mcpServers: [] }, { reply: {} })
      : step.expect("session/new", { cwd: "/work", mcpServers: [] }, { reply: { sessionId } }),
    step.expect("session/prompt", { sessionId }, { reply: { stopReason: "end_turn" } }),
  ] });
  const harness = new AcpHarness({
    dialect: GROK_DIALECT, cwd: "/work", stateDir: "/private/scope",
    options: { resume: "native-old", resumeCwd: changedCwd ? "/other" : "/work" },
    clientFactory: options => AcpClient.over(duplex, options),
  });
  const signals = harness.signals(context, stepOf(async () => true));
  try {
    const first = await signals.next();
    expect(first.value).toMatchObject({ signal: "harness_reported", sessionId });
    expect(harness.resumeNote).toContain("no standard scoped state-root");
    if (!loadSession) expect(harness.resumeNote).toContain("resume is unsupported");
    if (changedCwd) expect(harness.resumeNote).toContain("cwd changed");
    const rest: AiHarnessSignal[] = [];
    for await (const signal of signals) rest.push(signal);
    expect(rest.find(signal => signal.signal === "harness_reported")).toMatchObject({ resumeNote: harness.resumeNote });
    await peer.done();
  } finally { await signals.return(); harness.stop(); }
});

test("ACP missing native session falls back to a fresh session with a resume note", async () => {
  const { peer, duplex } = createScriptedAcpPeer({ role: "agent", script: [
    step.expect("initialize", {}, { reply: { ...INIT, agentCapabilities: { loadSession: true } } }),
    step.expect("authenticate", {}, { reply: {} }),
    step.expect("session/load", { sessionId: "stale", cwd: "/work", mcpServers: [] }, { error: { code: -32602, message: "Session not found" } }),
    step.expect("session/new", { cwd: "/work", mcpServers: [] }, { reply: { sessionId: "fresh" } }),
    step.expect("session/prompt", { sessionId: "fresh" }, { reply: { stopReason: "end_turn" } }),
  ] });
  const harness = new AcpHarness({ dialect: GROK_DIALECT, cwd: "/work", options: { resume: "stale", replayHistory: false }, clientFactory: options => AcpClient.over(duplex, options) });
  const out = await collect(harness, stepOf(async () => true));
  expect(endOf(out).status).toBe("completed");
  expect(out.find((signal) => signal.signal === "harness_reported")).toMatchObject({ sessionId: "fresh", resumeNote: expect.stringContaining("could not load") });
  expect(harness.sessionId).toBe("fresh");
  await peer.done();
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

describe("ACP steering protocol evidence (R10/R11)", () => {
  test.each(ACP_STEERING_DIALECTS)("$name: a delayed update with a known stale message ID is filtered before the continuation mapping", async ({ dialect }) => {
    const prior = "prior-message";
    const { peer, harness } = dialectHarness(dialect, [
      ...dialectOpen(dialect),
      PROMPT,
      chunk("first output", prior),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "cancelled" }, "p"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "second" }),
      chunk("stale old output", prior),
      chunk("fresh output"),
      step.reply({ stopReason: "end_turn" }, "second"),
    ]);
    const steering = new AiSteering();
    const steer = aiSteer(AiAgentCommandName.Inject, userMessage("u2", "correction"), { ref: "r-delayed" });
    let submitted = false;
    let deliveredAtFreshOutput: boolean | null = null;
    const out: AiHarnessSignal[] = [];
    for await (const signal of harness.signals(context, { ...stepOf(async () => true), steering })) {
      out.push(signal);
      if (!submitted && signal.signal === "model_started") {
        steering.submit(steer);
        submitted = true;
      }
      if (signal.signal === "model_delta" && signal.delta.kind === "text" && signal.delta.text === "fresh output") {
        deliveredAtFreshOutput = steering.hasDelivered;
      }
    }
    await peer.done();
    expect(endOf(out).status).toBe("completed");
    expect({ deltas: deltaTexts(out), deliveredAtFreshOutput }).toEqual({
      deltas: ["first output", "fresh output"],
      deliveredAtFreshOutput: false,
    });
    expect(steering.takeDelivered()).toEqual([steer]);
    expect(promptsOf(peer).map((prompt) => prompt.sessionId)).toEqual(["sess1", "sess1"]);
    expect(seenRequests(peer, "session/new")).toHaveLength(1);
  });

  const correlationCases = ACP_STEERING_DIALECTS.flatMap(({ name, dialect }) => [
    { name, dialect, label: "an unseen message ID", messageId: "unseen-message" as string | undefined },
    { name, dialect, label: "no message ID", messageId: undefined },
  ]);

  test.each(correlationCases)("$name: continuation output with $label is preserved but not acknowledged on the update", async ({ dialect, messageId }) => {
    const { peer, harness } = dialectHarness(dialect, [
      ...dialectOpen(dialect),
      PROMPT,
      chunk("working", "prior-message"),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "cancelled" }, "p"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "second" }),
      chunk("fresh output", messageId),
      step.reply({ stopReason: "end_turn" }, "second"),
    ]);
    const steering = new AiSteering();
    const steer = aiSteer(AiAgentCommandName.Inject, userMessage("u2", "correction"), { ref: "r-output" });
    let submitted = false;
    let deliveredAtFreshOutput: boolean | null = null;
    const out: AiHarnessSignal[] = [];
    for await (const signal of harness.signals(context, { ...stepOf(async () => true), steering })) {
      out.push(signal);
      if (!submitted && signal.signal === "model_started") {
        steering.submit(steer);
        submitted = true;
      }
      if (signal.signal === "model_delta" && signal.delta.kind === "text" && signal.delta.text === "fresh output") {
        deliveredAtFreshOutput = steering.hasDelivered;
      }
    }
    await peer.done();
    expect(endOf(out).status).toBe("completed");
    expect(deltaTexts(out)).toEqual(["working", "fresh output"]);
    expect(deliveredAtFreshOutput).toBe(false);
    expect(steering.takeDelivered()).toEqual([steer]);
    expect(promptsOf(peer).map((prompt) => prompt.sessionId)).toEqual(["sess1", "sess1"]);
  });

  test.each(ACP_STEERING_DIALECTS)("$name: independent cancellation of the continuation does not acknowledge the steer", async ({ dialect }) => {
    const { peer, harness } = dialectHarness(dialect, [
      ...dialectOpen(dialect),
      PROMPT,
      chunk("working", "prior-message"),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "cancelled" }, "p"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "second" }),
      step.reply({ stopReason: "cancelled" }, "second"),
    ]);
    const steering = new AiSteering();
    const steer = aiSteer(AiAgentCommandName.Inject, userMessage("u2", "correction"), { ref: "r-independent" });
    let submitted = false;
    const out: AiHarnessSignal[] = [];
    for await (const signal of harness.signals(context, { ...stepOf(async () => true), steering })) {
      out.push(signal);
      if (!submitted && signal.signal === "model_started") {
        steering.submit(steer);
        submitted = true;
      }
    }
    await peer.done();
    expect(endOf(out).status).toBe("canceled");
    expect(promptsOf(peer).map((prompt) => prompt.sessionId)).toEqual(["sess1", "sess1"]);
    expect(seenRequests(peer, "session/cancel")).toHaveLength(1);
    expect(steering.takeDelivered()).toEqual([]);
    expect(steering.close()).toEqual([steer]);
  });

  test.each(ACP_STEERING_DIALECTS)("$name: normal completion racing a cancellation continues in the same session", async ({ dialect }) => {
    const { peer, harness } = dialectHarness(dialect, [
      ...dialectOpen(dialect),
      PROMPT,
      chunk("working"),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "end_turn" }, "p"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "second" }),
      chunk("after change"),
      step.reply({ stopReason: "end_turn" }, "second"),
    ]);
    const steering = new AiSteering();
    const steer = aiSteer(AiAgentCommandName.Inject, userMessage("u2", "correction"), { ref: "r-race" });
    let submitted = false;
    const out: AiHarnessSignal[] = [];
    for await (const signal of harness.signals(context, { ...stepOf(async () => true), steering })) {
      out.push(signal);
      if (!submitted && signal.signal === "model_started") {
        steering.submit(steer);
        submitted = true;
      }
    }
    await peer.done();
    expect(endOf(out).status).toBe("completed");
    expect(deltaTexts(out)).toEqual(["working", "after change"]);
    expect(seenRequests(peer, "session/cancel")).toHaveLength(1);
    const prompts = promptsOf(peer);
    expect(prompts.map((prompt) => prompt.sessionId)).toEqual(["sess1", "sess1"]);
    expect(prompts[1]?.text).toBe("correction");
    expect(seenRequests(peer, "session/new")).toHaveLength(1);
    expect(steering.takeDelivered()).toEqual([steer]);
  });

  test.each(ACP_STEERING_DIALECTS)("$name: a background update followed by a correction continues in order on one session", async ({ dialect }) => {
    const { peer, harness } = dialectHarness(dialect, [
      ...dialectOpen(dialect),
      PROMPT,
      chunk("one"),
      chunk("two"),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "cancelled" }, "p"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "bg" }),
      chunk("background done"),
      step.reply({ stopReason: "end_turn" }, "bg"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "correction" }),
      chunk("done"),
      step.reply({ stopReason: "end_turn" }, "correction"),
    ]);
    const steering = new AiSteering();
    const background = aiSteer(AiAgentCommandName.Inject, userMessage("u2", "background note"), { interrupt: false, ref: "bg" });
    const correction = aiSteer(AiAgentCommandName.Inject, userMessage("u3", "correction"), { interrupt: true, ref: "correction" });
    let backgroundSent = false;
    let correctionSent = false;
    const out: AiHarnessSignal[] = [];
    for await (const signal of harness.signals(context, { ...stepOf(async () => true), steering })) {
      out.push(signal);
      if (!backgroundSent && signal.signal === "model_started") {
        steering.submit(background);
        backgroundSent = true;
      } else if (!correctionSent && signal.signal === "model_delta") {
        steering.submit(correction);
        correctionSent = true;
      }
    }
    await peer.done();
    expect(endOf(out).status).toBe("completed");
    const prompts = promptsOf(peer);
    expect(prompts.map((prompt) => prompt.sessionId)).toEqual(["sess1", "sess1", "sess1"]);
    expect(prompts.slice(1).map((prompt) => prompt.text)).toEqual(["background note", "correction"]);
    expect(seenRequests(peer, "session/cancel")).toHaveLength(1);
    expect(seenRequests(peer, "session/new")).toHaveLength(1);
    expect(steering.takeDelivered().map((delivered) => delivered.ref)).toEqual(["bg", "correction"]);
  });

  test.each(ACP_STEERING_DIALECTS)("$name: a failure on the continuation prompt ends failed once without restarting", async ({ dialect }) => {
    const { peer, harness } = dialectHarness(dialect, [
      ...dialectOpen(dialect),
      PROMPT,
      chunk("working"),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "cancelled" }, "p"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "second" }),
      step.replyError({ code: -32603, message: "second prompt failed" }, "second"),
    ]);
    const steering = new AiSteering();
    const steer = aiSteer(AiAgentCommandName.Inject, userMessage("u2", "correction"), { ref: "r-second" });
    let submitted = false;
    const out: AiHarnessSignal[] = [];
    for await (const signal of harness.signals(context, { ...stepOf(async () => true), steering })) {
      out.push(signal);
      if (!submitted && signal.signal === "model_started") {
        steering.submit(steer);
        submitted = true;
      }
    }
    await peer.done();
    const ended = endOf(out);
    expect(ended.status).toBe("failed");
    expect(ended.error?.code).toBe(AiErrorCode.CliApiError);
    expect(ended.error?.message).toContain("second prompt failed");
    expect(promptsOf(peer).map((prompt) => prompt.sessionId)).toEqual(["sess1", "sess1"]);
    expect(seenRequests(peer, "session/new")).toHaveLength(1);
    expect(steering.takeDelivered()).toEqual([]);
    expect(steering.close()).toEqual([steer]);
  });

  test.each(ACP_STEERING_DIALECTS)("$name: a second correction while cancelling sends one cancel and continues one steer per prompt", async ({ dialect }) => {
    const { peer, harness } = dialectHarness(dialect, [
      ...dialectOpen(dialect),
      PROMPT,
      chunk("working"),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "cancelled" }, "p"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "first" }),
      chunk("first done"),
      step.reply({ stopReason: "end_turn" }, "first"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "second" }),
      chunk("second done"),
      step.reply({ stopReason: "end_turn" }, "second"),
    ]);
    const steering = new AiSteering();
    const first = aiSteer(AiAgentCommandName.Inject, userMessage("u2", "first correction"), { ref: "first" });
    const second = aiSteer(AiAgentCommandName.Inject, userMessage("u3", "second correction"), { ref: "second" });
    let firstSent = false;
    let secondSent = false;
    const out: AiHarnessSignal[] = [];
    for await (const signal of harness.signals(context, { ...stepOf(async () => true), steering })) {
      out.push(signal);
      if (!firstSent && signal.signal === "model_started") {
        steering.submit(first);
        firstSent = true;
      } else if (!secondSent && signal.signal === "model_delta") {
        steering.submit(second);
        secondSent = true;
      }
    }
    await peer.done();
    expect(endOf(out).status).toBe("completed");
    expect(seenRequests(peer, "session/cancel")).toHaveLength(1);
    const prompts = promptsOf(peer);
    expect(prompts.map((prompt) => prompt.sessionId)).toEqual(["sess1", "sess1", "sess1"]);
    expect(prompts.slice(1).map((prompt) => prompt.text)).toEqual(["first correction", "second correction"]);
    expect(steering.takeDelivered().map((delivered) => delivered.ref)).toEqual(["first", "second"]);
  });
});

describe("ACP R10/R11 delivery integration", () => {
  test.each(ACP_STEERING_DIALECTS)("$name: reserved FIFO steers are accepted one continuation prompt at a time after correlated outcomes", async ({ dialect }) => {
    const { peer, harness } = dialectHarness(dialect, [
      ...dialectOpen(dialect),
      PROMPT,
      chunk("working", "prior-message"),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "cancelled" }, "p"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "first" }),
      chunk("first done", "fresh-first"),
      step.reply({ stopReason: "end_turn" }, "first"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "second" }),
      chunk("second done", "fresh-second"),
      step.reply({ stopReason: "end_turn" }, "second"),
    ]);
    const delivery = new FakeSteerDelivery();
    const steering = new AiSteering();
    const first = injectSteer("first correction", { ref: "r1" });
    const second = injectSteer("second correction", { ref: "r2" });
    let firstSent = false;
    let secondSent = false;
    let acceptedAtFirstChunk: boolean | null = null;
    const out: AiHarnessSignal[] = [];
    for await (const signal of harness.signals(context, { ...stepOf(async () => true), steering, steerDelivery: delivery })) {
      out.push(signal);
      if (!firstSent && signal.signal === "model_started") {
        steering.submit(first);
        firstSent = true;
      } else if (!secondSent && signal.signal === "model_delta") {
        steering.submit(second);
        secondSent = true;
      }
      if (signal.signal === "model_delta" && signal.delta.kind === "text" && signal.delta.text === "first done") {
        acceptedAtFirstChunk = delivery.calls.includes("accept:r1");
      }
    }
    await peer.done();
    expect(endOf(out).status).toBe("completed");
    expect(seenRequests(peer, "session/cancel")).toHaveLength(1);
    const prompts = promptsOf(peer);
    expect(prompts.map((prompt) => prompt.sessionId)).toEqual(["sess1", "sess1", "sess1"]);
    expect(prompts.slice(1).map((prompt) => prompt.text)).toEqual(["first correction", "second correction"]);
    expect(acceptedAtFirstChunk).toBe(false);
    expect(delivery.calls).toEqual([
      "reserve:r1",
      "beginWrite:r1",
      "accept:r1",
      "reserve:r2",
      "beginWrite:r2",
      "accept:r2",
    ]);
    expect(delivery.attempts.map((attempt) => [attempt.requestId, attempt.state])).toEqual([
      ["r1", FakeDeliveryState.Accepted],
      ["r2", FakeDeliveryState.Accepted],
    ]);
    expect(steering.takeDelivered().map((steer) => steer.ref)).toEqual(["r1", "r2"]);
  });

  test.each(ACP_STEERING_DIALECTS)("$name: two distinct continuation prompt outcomes settle their own delivery attempts", async ({ dialect }) => {
    const { peer, harness } = dialectHarness(dialect, [
      ...dialectOpen(dialect),
      PROMPT,
      chunk("working", "prior-message"),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "cancelled" }, "p"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "first" }),
      chunk("first done", "fresh-first"),
      step.reply({ stopReason: "end_turn" }, "first"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "second" }),
      step.reply({ stopReason: "cancelled" }, "second"),
    ]);
    const delivery = new FakeSteerDelivery();
    const steering = new AiSteering();
    const first = injectSteer("first correction", { ref: "r1" });
    const second = injectSteer("second correction", { ref: "r2" });
    let firstSent = false;
    let secondSent = false;
    const out: AiHarnessSignal[] = [];
    for await (const signal of harness.signals(context, { ...stepOf(async () => true), steering, steerDelivery: delivery })) {
      out.push(signal);
      if (!firstSent && signal.signal === "model_started") {
        steering.submit(first);
        firstSent = true;
      } else if (!secondSent && signal.signal === "model_delta") {
        steering.submit(second);
        secondSent = true;
      }
    }
    await peer.done();
    expect(endOf(out).status).toBe("canceled");
    expect(promptsOf(peer).map((prompt) => prompt.sessionId)).toEqual(["sess1", "sess1", "sess1"]);
    expect(promptsOf(peer).slice(1).map((prompt) => prompt.text)).toEqual(["first correction", "second correction"]);
    expect(delivery.calls).toEqual([
      "reserve:r1",
      "beginWrite:r1",
      "accept:r1",
      "reserve:r2",
      "beginWrite:r2",
      "uncertain:r2:ambiguous_write",
    ]);
    expect(delivery.attempts.map((attempt) => [attempt.requestId, attempt.state])).toEqual([
      ["r1", FakeDeliveryState.Accepted],
      ["r2", FakeDeliveryState.Uncertain],
    ]);
    expect(steering.takeDelivered().map((steer) => steer.ref)).toEqual(["r1"]);
    expect(steering.close().map((steer) => steer.ref)).toEqual(["r2"]);
  });

  test.each(ACP_STEERING_DIALECTS)("$name: independent cancellation racing a queued correction holds delivery uncertain and does not send the follower", async ({ dialect }) => {
    const { peer, harness } = dialectHarness(dialect, [
      ...dialectOpen(dialect),
      PROMPT,
      chunk("working", "prior-message"),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "cancelled" }, "p"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "first" }),
      step.reply({ stopReason: "cancelled" }, "first"),
    ]);
    const delivery = new FakeSteerDelivery();
    const steering = new AiSteering();
    const first = injectSteer("first correction", { ref: "r1" });
    const second = injectSteer("second correction", { ref: "r2" });
    let firstSent = false;
    let secondSent = false;
    const out: AiHarnessSignal[] = [];
    for await (const signal of harness.signals(context, { ...stepOf(async () => true), steering, steerDelivery: delivery })) {
      out.push(signal);
      if (!firstSent && signal.signal === "model_started") {
        steering.submit(first);
        firstSent = true;
      } else if (!secondSent && signal.signal === "model_delta") {
        steering.submit(second);
        secondSent = true;
      }
    }
    await peer.done();
    expect(endOf(out).status).toBe("canceled");
    expect(seenRequests(peer, "session/cancel")).toHaveLength(1);
    const prompts = promptsOf(peer);
    expect(prompts.map((prompt) => prompt.sessionId)).toEqual(["sess1", "sess1"]);
    expect(prompts[1]?.text).toBe("first correction");
    expect(delivery.calls).toEqual(["reserve:r1", "beginWrite:r1", "uncertain:r1:ambiguous_write"]);
    expect(delivery.attempts[0]).toMatchObject({
      requestId: "r1",
      state: FakeDeliveryState.Uncertain,
      uncertainty: AiSteerDeliveryUncertainty.AmbiguousWrite,
    });
    expect(steering.takeDelivered()).toEqual([]);
    expect(steering.close().map((steer) => steer.ref)).toEqual(["r1", "r2"]);
  });

  test.each(ACP_STEERING_DIALECTS)("$name: a lost continuation prompt marks its attempt uncertain and does not acknowledge", async ({ dialect }) => {
    const { peer, harness } = dialectHarness(dialect, [
      ...dialectOpen(dialect),
      PROMPT,
      chunk("working", "prior-message"),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "cancelled" }, "p"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "first" }),
      chunk("partial", "fresh-output"),
      step.close(),
    ]);
    const delivery = new FakeSteerDelivery();
    const steering = new AiSteering();
    const correction = injectSteer("correction", { ref: "r1" });
    let submitted = false;
    const out: AiHarnessSignal[] = [];
    for await (const signal of harness.signals(context, { ...stepOf(async () => true), steering, steerDelivery: delivery })) {
      out.push(signal);
      if (!submitted && signal.signal === "model_started") {
        steering.submit(correction);
        submitted = true;
      }
    }
    await peer.done();
    const ended = endOf(out);
    expect(ended.status).toBe("failed");
    expect(ended.error?.code).toBe(AiErrorCode.CliNoResult);
    expect(promptsOf(peer).map((prompt) => prompt.sessionId)).toEqual(["sess1", "sess1"]);
    expect(seenRequests(peer, "session/new")).toHaveLength(1);
    expect(delivery.calls).toEqual(["reserve:r1", "beginWrite:r1", "uncertain:r1:terminal_exit"]);
    expect(delivery.attempts[0]).toMatchObject({
      requestId: "r1",
      state: FakeDeliveryState.Uncertain,
      uncertainty: AiSteerDeliveryUncertainty.TerminalExit,
    });
    expect(steering.takeDelivered()).toEqual([]);
  });

  test.each(ACP_STEERING_DIALECTS)("$name: a refused write releases the unused reservation without sending the steer", async ({ dialect }) => {
    const { peer, harness } = dialectHarness(dialect, [
      ...dialectOpen(dialect),
      PROMPT,
      chunk("working", "prior-message"),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "cancelled" }, "p"),
    ]);
    const delivery = new FakeSteerDelivery({ beginWrite: () => false });
    const steering = new AiSteering();
    const correction = injectSteer("correction", { ref: "r1" });
    let submitted = false;
    const out: AiHarnessSignal[] = [];
    for await (const signal of harness.signals(context, { ...stepOf(async () => true), steering, steerDelivery: delivery })) {
      out.push(signal);
      if (!submitted && signal.signal === "model_started") {
        steering.submit(correction);
        submitted = true;
      }
    }
    await peer.done();
    expect(endOf(out).status).toBe("canceled");
    expect(promptsOf(peer)).toHaveLength(1);
    expect(delivery.calls).toEqual(["reserve:r1", "beginWrite:r1", "release:r1"]);
    expect(delivery.attempts[0]?.state).toBe(FakeDeliveryState.Released);
    expect(steering.takeDelivered()).toEqual([]);
    expect(steering.close()).toEqual([correction]);
  });

  test.each(ACP_STEERING_DIALECTS)("$name: a denied reservation does not bypass the FIFO head", async ({ dialect }) => {
    const { peer, harness } = dialectHarness(dialect, [
      ...dialectOpen(dialect),
      PROMPT,
      chunk("working", "prior-message"),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "cancelled" }, "p"),
    ]);
    const delivery = new FakeSteerDelivery({ reserve: () => false });
    const steering = new AiSteering();
    const first = injectSteer("first correction", { ref: "r1" });
    const second = injectSteer("second correction", { ref: "r2" });
    let firstSent = false;
    let secondSent = false;
    const out: AiHarnessSignal[] = [];
    for await (const signal of harness.signals(context, { ...stepOf(async () => true), steering, steerDelivery: delivery })) {
      out.push(signal);
      if (!firstSent && signal.signal === "model_started") {
        steering.submit(first);
        firstSent = true;
      } else if (!secondSent && signal.signal === "model_delta") {
        steering.submit(second);
        secondSent = true;
      }
    }
    await peer.done();
    expect(endOf(out).status).toBe("canceled");
    expect(promptsOf(peer)).toHaveLength(1);
    expect(delivery.calls).toEqual(["reserve:r1"]);
    expect(delivery.attempts).toHaveLength(0);
    expect(steering.takeDelivered()).toEqual([]);
    expect(steering.close().map((steer) => steer.ref)).toEqual(["r1", "r2"]);
  });

  const stopStages = ACP_STEERING_DIALECTS.flatMap(({ name, dialect }) => [
    { name, dialect, stage: "reserve", calls: ["reserve:r1", "release:r1"] },
    { name, dialect, stage: "beginWrite", calls: ["reserve:r1", "beginWrite:r1", "release:r1"] },
  ]);

  test.each(stopStages)("$name: Stop during $stage releases the unused reservation before sending", async ({ dialect, stage, calls }) => {
    const cancellation = stoppable();
    const stopAfter = (): boolean => {
      cancellation.stop("stop now");
      return true;
    };
    const delivery = new FakeSteerDelivery({
      ...(stage === "reserve" ? { reserve: stopAfter } : { beginWrite: stopAfter }),
    });
    const { peer, harness } = dialectHarness(dialect, [
      ...dialectOpen(dialect),
      PROMPT,
      chunk("working", "prior-message"),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "cancelled" }, "p"),
    ]);
    const steering = new AiSteering();
    const correction = injectSteer("correction", { ref: "r1" });
    let submitted = false;
    const out: AiHarnessSignal[] = [];
    for await (const signal of harness.signals(context, {
      ...stepOf(async () => true),
      steering,
      steerDelivery: delivery,
      cancellation: cancellation.view,
    })) {
      out.push(signal);
      if (!submitted && signal.signal === "model_started") {
        steering.submit(correction);
        submitted = true;
      }
    }
    await peer.done();
    const ended = endOf(out);
    expect(ended.status).toBe("canceled");
    expect(ended.reason).toBe("stop now");
    expect(promptsOf(peer)).toHaveLength(1);
    expect(delivery.calls).toEqual(calls);
    expect(delivery.attempts[0]?.state).toBe(FakeDeliveryState.Released);
    expect(steering.takeDelivered()).toEqual([]);
    expect(steering.close()).toEqual([correction]);
  });

  test.each(ACP_STEERING_DIALECTS)("$name: a refused accept holds delivery without acknowledging and stops followers", async ({ dialect }) => {
    const { peer, harness } = dialectHarness(dialect, [
      ...dialectOpen(dialect),
      PROMPT,
      chunk("working", "prior-message"),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "cancelled" }, "p"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "first" }),
      chunk("first done", "fresh-first"),
      step.reply({ stopReason: "end_turn" }, "first"),
    ]);
    const delivery = new FakeSteerDelivery({ accept: () => false });
    const steering = new AiSteering();
    const first = injectSteer("first correction", { ref: "r1" });
    const second = injectSteer("second correction", { ref: "r2" });
    let firstSent = false;
    let secondSent = false;
    const out: AiHarnessSignal[] = [];
    for await (const signal of harness.signals(context, { ...stepOf(async () => true), steering, steerDelivery: delivery })) {
      out.push(signal);
      if (!firstSent && signal.signal === "model_started") {
        steering.submit(first);
        firstSent = true;
      } else if (!secondSent && signal.signal === "model_delta") {
        steering.submit(second);
        secondSent = true;
      }
    }
    await peer.done();
    expect(promptsOf(peer)).toHaveLength(2);
    expect(delivery.calls).toEqual(["reserve:r1", "beginWrite:r1", "accept:r1", "uncertain:r1:terminal_exit"]);
    expect(delivery.attempts[0]).toMatchObject({
      requestId: "r1",
      state: FakeDeliveryState.Uncertain,
      uncertainty: AiSteerDeliveryUncertainty.TerminalExit,
    });
    expect(steering.takeDelivered()).toEqual([]);
    expect(steering.close().map((steer) => steer.ref)).toEqual(["r1", "r2"]);
  });

  test.each(ACP_STEERING_DIALECTS)("$name: a correction while tool permission is pending cancels once and continues in the same session", async ({ dialect }) => {
    const { peer, harness } = dialectHarness(dialect, [
      ...dialectOpen(dialect),
      PROMPT,
      chunk("working", "prior-message"),
      toolCall("edit"),
      permission("ao"),
      step.expect("session/cancel", { sessionId: "sess1" }),
      step.reply({ stopReason: "cancelled" }, "p"),
      step.expect("session/prompt", { sessionId: "sess1" }, { label: "correction" }),
      chunk("continued", "fresh"),
      step.reply({ stopReason: "end_turn" }, "correction"),
    ]);
    const steering = new AiSteering();
    const correction = injectSteer("correction", { ref: "perm" });
    let submitted = false;
    const approver = async (): Promise<boolean> => {
      if (!submitted) {
        submitted = true;
        steering.submit(correction);
      }
      return true;
    };
    const out = await collect(harness, { ...stepOf(approver), steering });
    await peer.done();
    expect(endOf(out).status).toBe("completed");
    expect(seenRequests(peer, "session/cancel")).toHaveLength(1);
    const prompts = promptsOf(peer);
    expect(prompts.map((prompt) => prompt.sessionId)).toEqual(["sess1", "sess1"]);
    expect(prompts[1]?.text).toBe("correction");
    expect(seenRequests(peer, "session/new")).toHaveLength(1);
    expect(steering.takeDelivered()).toEqual([correction]);
  });
});

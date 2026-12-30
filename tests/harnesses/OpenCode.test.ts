import { describe, expect, test } from "bun:test";
import { AiMessageSchema } from "@agent-harness/core/Messages";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import type { AiAgentContext, IAiHarnessServices, AiHarnessSignal } from "@agent-harness/agent/Authoring";
import { startServing } from "@agent-harness/agent/tools/Serve";
import { AcpClient, AcpHarness, AcpSessionPhase, OPENCODE_DIALECT } from "@agent-harness/harnesses";
import { createScriptedAcpPeer, step, type PeerStep } from "../../packages/acp/src/testing";
import { assertOpenCodeOptions, parseOpenCodeModels, selectOpenCodeOptions } from "../../packages/harnesses/src/acp/OpenCodeSelection";
import { openCodeHarness } from "../../plugins/harnesses/src/OpenCode";

// Synthetic fixtures using Astra's verified 1.19.6 ACP v1 model/effort IDs; not a full CLI capture.
const MODEL = "opencode/deepseek-v4.1-flash-free";
const INIT = { protocolVersion: 1, agentInfo: { name: "opencode", version: "1.19.6" }, agentCapabilities: { loadSession: true } };
const options = (model: string = MODEL, variant = "high") => [
  { id: "model", category: "model", type: "select", currentValue: model, options: [
    { group: "OpenCode", options: [{ value: MODEL, name: "DeepSeek Flash Free" }, { value: "other/model", name: "Other" }] },
    { value: "disabled/model", name: "Disabled", disabled: true },
  ] },
  { id: "effort", category: "thought_level", type: "select", currentValue: variant,
    options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }, { value: "max", name: "Max", disabled: true }] },
];
const open = (configOptions: unknown[] = options()): PeerStep[] => [
  step.expect("initialize", { protocolVersion: 1 }, { reply: INIT }),
  step.expect("session/new", { cwd: "/work", mcpServers: [] }, { reply: { sessionId: "s", configOptions } }),
];
const modelSet = (reply: unknown = { configOptions: options() }) => step.expect("session/set_config_option", { sessionId: "s", configId: "model", value: MODEL }, { reply });
const variantSet = (reply: unknown = { configOptions: options(MODEL, "low") }) => step.expect("session/set_config_option", { sessionId: "s", configId: "effort", value: "low" }, { reply });
const chunk = step.notify("session/update", { sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello" } } });
const handlers = { onUpdate: () => undefined, onTurnLost: () => undefined, onPermission: async () => ({ outcome: { outcome: "cancelled" as const } }) };
const user = AiMessageSchema.parse({ id: "u", role: "user", content: [{ kind: "text", text: "hello" }] });
const context = { settings: { modelId: MODEL }, system: null, messages: [user], availableSummaries: [], turn: { messages: [user] } } as unknown as AiAgentContext;
const services = (approver: ((ask: unknown) => Promise<boolean>) | null = async () => false): IAiHarnessServices => ({
  toolset: { specs: new Map(), enabled: [] }, approver, autoApprove: null, caller: { id: "test" },
  permissions: null, askTimeout: null, approvalTimeout: null, ids: () => "t", clock: { now: () => new Date() },
  cancellation: { requested: null, wait: () => new Promise<string>(() => undefined) }, generator: {},
  serveTools: startServing, tools: null,
}) as unknown as IAiHarnessServices;

async function run(script: readonly PeerStep[], reasoning?: string, cancel = false) {
  const { peer, duplex } = createScriptedAcpPeer({ role: "agent", script: [...script] });
  let client!: AcpClient;
  const harness = new AcpHarness({ dialect: OPENCODE_DIALECT, cwd: "/work", nativeModel: true,
    clientFactory: config => client = AcpClient.over(duplex, { ...config, handlers: { ...config.handlers,
      onUpdate(update, turnId) {
        config.handlers.onUpdate(update, turnId);
        if (cancel && update.sessionUpdate === "agent_message_chunk") harness.stop();
      },
    } }),
  });
  const settings = await harness.textSettings(MODEL, reasoning === undefined ? {} : { reasoning });
  const signals: AiHarnessSignal[] = [];
  for await (const signal of harness.signals(context, services())) signals.push(signal);
  await peer.done();
  const methods = peer.received.flatMap(message => "method" in message ? [message.method] : []);
  return { signals, methods, client, settings };
}

describe("OpenCode ACP contract", () => {
  test("the verified pure ACP v1 launch uses OpenCode's existing protocol contract", () => {
    expect(OPENCODE_DIALECT.argv).toEqual(["acp", "--pure"]);
    expect(OPENCODE_DIALECT.initializeParams().protocolVersion).toBe(1);
  });

  test("grouped models preserve native identities and exclude disabled values", () => {
    expect(parseOpenCodeModels(options()).map(model => model.id)).toEqual([MODEL, "other/model"]);
  });

  test.each([
    ["1.19.5", true], ["1.19.6", false], ["1.20.0", false], ["dev", true], [undefined, true],
  ] as const)("version %s refused=%s", (version, refused) => {
    expect(OPENCODE_DIALECT.versionGate({ protocolVersion: 1, agentInfo: version === undefined ? undefined : { name: "opencode", version } }) !== null).toBe(refused);
  });

  test("missing approver refuses before starting OpenCode", async () => {
    const harness = new AcpHarness({
      dialect: OPENCODE_DIALECT, cwd: "/work", nativeModel: true,
      clientFactory: () => { throw new Error("OpenCode must not start without an approver"); },
    });
    const signals: AiHarnessSignal[] = [];
    for await (const signal of harness.signals(context, services(null))) signals.push(signal);
    expect(signals).toMatchObject([{ signal: "harness_end", error: { code: AiErrorCode.CliApprovalUnavailable } }]);
  });

  test("exact model and default low are confirmed before a streaming prompt", async () => {
    const result = await run([...open(), modelSet(), variantSet(),
      step.expect("session/prompt", { sessionId: "s" }, { label: "p" }), chunk, step.reply({ stopReason: "end_turn" }, "p")]);
    expect(result.methods).toEqual(["initialize", "session/new", "session/set_config_option", "session/set_config_option", "session/prompt"]);
    expect(result.settings).toMatchObject({ modelId: MODEL, reasoning: "low" });
    expect(result.signals.some(signal => signal.signal === "model_delta" && signal.delta.kind === "text" && signal.delta.text === "hello")).toBe(true);
    expect(result.client.state.phase).toBe(AcpSessionPhase.Closed);
  });

  test.each([
    { name: "missing model option", script: [...open([])] },
    { name: "unadvertised model", script: [...open([{ ...options()[0], options: [{ value: "other/model" }] }])] },
    { name: "missing variant option", script: [...open(), modelSet({ configOptions: [options()[0]] })] },
    { name: "unsupported explicit variant", script: [...open(), modelSet()], reasoning: "medium" },
    { name: "disabled variant", script: [...open(), modelSet()], reasoning: "max" },
    { name: "missing confirmation", script: [...open(), modelSet({})] },
    { name: "model fallback acknowledgement", script: [...open(), modelSet({ configOptions: options("other/model") })] },
    ...["thought_level", "variant"].map(id => ({
      name: id + " is not the effort configId",
      reasoning: undefined,
      script: [...open(), modelSet({ configOptions: [
        options()[0], { id, category: "thought_level", type: "select", currentValue: "high", options: [{ value: "low" }] },
      ] })],
    })),
    { name: "model-specific variants replace stale choices", script: [...open(), modelSet({ configOptions: [
      options()[0], { id: "effort", category: "thought_level", type: "select", currentValue: "high", options: [{ value: "high" }] },
    ] })] },
    { name: "changed model in variant reply", script: [...open(), modelSet(), variantSet({ configOptions: options("other/model", "low") })] },
    { name: "wrong variant in reply", script: [...open(), modelSet(), variantSet({ configOptions: options(MODEL, "high") })] },
    { name: "RPC refusal", script: [...open(), step.expect("session/set_config_option", {}, { error: { code: -32602, message: "unsupported" } })] },
  ])("$name fails before dispatch and closes the client", async ({ script, reasoning }) => {
    const result = await run(script, reasoning);
    expect(result.methods).not.toContain("session/prompt");
    expect(result.signals).toContainEqual(expect.objectContaining({ signal: "harness_end", status: "failed" }));
    expect(result.client.state.phase).toBe(AcpSessionPhase.Closed);
  });

  test("stop sends ACP cancel and awaits the native cancelled result", async () => {
    const result = await run([...open(), modelSet(), variantSet(),
      step.expect("session/prompt", {}, { label: "p" }), chunk,
      step.expect("session/cancel", { sessionId: "s" }), step.reply({ stopReason: "cancelled" }, "p")], undefined, true);
    expect(result.methods).toContain("session/cancel");
    expect(result.client.state.phase).toBe(AcpSessionPhase.Closed);
  });

  test.each([
    { temperature: 0.2 }, { maxOutputTokens: 100 }, { route: { models: ["other/model"] } }, { reasoning: "unknown" },
  ])("unsupported turn options refuse during settings resolution: %j", async values => {
    const harness = new AcpHarness({ dialect: OPENCODE_DIALECT, cwd: "/work", nativeModel: true });
    expect(await harness.textSettings(MODEL, values)).toMatchObject({ kind: "request", code: "invalid_request" });
  });

  test.each([{}, { reasoning: undefined }])("omitted reasoning is recorded as low: %j", async values => {
    const harness = new AcpHarness({ dialect: OPENCODE_DIALECT, cwd: "/work", nativeModel: true });
    expect(await harness.textSettings(MODEL, values)).toMatchObject({ modelId: MODEL, reasoning: "low" });
  });

  test("a changed selection between preparation and dispatch is refused", () => {
    const client: Pick<AcpClient, "configOptions"> = { configOptions: options("other/model", "low") };
    expect(() => assertOpenCodeOptions(client, MODEL, "low")).toThrow(/changed/);
  });

  test("a loaded session is reselected before prompting", async () => {
    const { peer, duplex } = createScriptedAcpPeer({ role: "agent", script: [
      step.expect("initialize", { protocolVersion: 1 }, { reply: INIT }),
      step.expect("session/load", { sessionId: "s" }, { reply: { configOptions: options("other/model") } }),
      modelSet(), variantSet(), step.expect("session/prompt", {}, { reply: { stopReason: "end_turn" } }),
    ] });
    const client = AcpClient.over(duplex, { dialect: OPENCODE_DIALECT, cwd: "/work", handlers });
    try {
      expect((await client.open("s")).resumed).toBe(true);
      await selectOpenCodeOptions(client, MODEL, "low");
      await client.prompt("t", "hello");
      await peer.done();
    } finally { await client.close(); }
  });

  test.each([
    [{}, {}], [{}, { allowAmbientLogin: true, apiKeySecret: "secret:unused" }],
    [{ model: "provider:catalogue" }, { allowAmbientLogin: true }],
    [{ model: null }, { allowAmbientLogin: true }],
  ] as const)("invalid plugin routes refuse without launching a process", (input, plugin) => {
    expect(() => openCodeHarness(input, plugin)).toThrow();
  });
});

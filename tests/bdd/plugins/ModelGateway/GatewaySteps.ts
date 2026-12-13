import { expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { CodexBinding, ClaudeCodeBinding } from "@agent-harness/harnesses";
import { CODECS, startModelGateway } from "@agent-harness/harnesses/model-gateway/index";
import type { AiModelGateway, GatewayRequest, IGatewayCodec } from "@agent-harness/harnesses/model-gateway/index";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { aiCallError, AiTurnSchema, isAiCallError } from "@agent-harness/core/generation/index";
import type { AiCallError } from "@agent-harness/core/Errors";
import type { IAiGenerator } from "@agent-harness/core/Execution";
import { StreamAssembler } from "@agent-harness/core/generation/Streaming";
import type { AiDelta, AiStreamEvent } from "@agent-harness/core/generation/Streaming";
import type { AiMessage } from "@agent-harness/core/Messages";
import { StepRegistry } from "../../Gherkin";
import { ScriptedModel, scriptedCapabilities, scriptedReply } from "../../../support/ScriptedModel";

/** One scripted reply of the model: the deltas it streams (the generation is assembled from them), or the error it ends in. */
type Reply = { readonly events: readonly AiDelta[] } | { readonly error: Record<string, unknown> } | { readonly errorAfter: readonly AiDelta[]; readonly error: Record<string, unknown> };

/** A model behind the client: answers from a script, and records the address and the chat request of each call. */
export class GatewayModel extends ScriptedModel implements IAiGenerator {
  readonly asked: { readonly address: string; readonly request: ChatRequest }[] = [];

  readonly addresses: string[] = [];

  private calls = 0;

  /** What an address means (a harness route asks): a provider and a model with a 200 000 token window. */
  async resolve(address: string): Promise<never> {
    const [providerId = "", ...rest] = address.split(":");
    const capabilities = scriptedCapabilities();
    return { provider: { id: providerId, protocol: "scripted", connection: {} }, model: { providerId, id: rest.join(":") }, capabilities, defaults: {} } as never;
  }

  constructor(private readonly replies: readonly Reply[]) {
    super();
  }

  override async capabilities(address?: string): Promise<ReturnType<typeof scriptedCapabilities>> {
    this.addresses.push(address ?? "");
    return super.capabilities(address);
  }

  private next(request: ChatRequest): Reply {
    this.asked.push({ address: request.model ?? "", request });
    const reply = scriptedReply(this.replies, this.calls);
    this.calls += 1;
    return reply;
  }

  async generate(request: ChatRequest): Promise<ReturnType<typeof generationOf> | AiCallError> {
    const reply = this.next(request);
    return "events" in reply ? generationOf(reply.events) : aiCallError(errorOf(reply.error));
  }

  async *stream(request: ChatRequest): AsyncGenerator<AiStreamEvent, void, undefined> {
    const reply = this.next(request);
    if ("events" in reply) {
      yield* reply.events;
      yield generationOf(reply.events);
    } else if ("errorAfter" in reply) {
      yield* reply.errorAfter;
      yield aiCallError(errorOf(reply.error));
    } else {
      yield aiCallError(errorOf(reply.error));
    }
  }
}

function errorOf(raw: Record<string, unknown>): Parameters<typeof aiCallError>[0] {
  return { kind: String(raw["kind"] ?? "request"), code: String(raw["code"] ?? "failed"), message: String(raw["message"] ?? "failed"), retryable: raw["retryable"] === true } as Parameters<typeof aiCallError>[0];
}

/** The generation a list of deltas adds up to (what a binding's stream ends with). */
function generationOf(events: readonly AiDelta[]): ReturnType<typeof AiTurnSchema.parse> {
  const assembler = new StreamAssembler();
  for (const event of events) {
    const failed = assembler.add(event);
    if (failed !== null) {
      throw new Error(failed.message);
    }
  }
  const done = assembler.finish();
  if (isAiCallError(done)) {
    throw new Error(done.message);
  }
  return AiTurnSchema.parse(done);
}

/** The answer of one HTTP request. */
type Answer = { readonly status: number; readonly type: string; readonly text: string };

/** The world of a model gateway scenario. */
export class GatewayWorld {
  request: unknown;

  decoded: GatewayRequest | undefined;

  refused: string | undefined;

  stream: AiDelta[] = [];

  failure: AiCallError | undefined;

  frames: Frame[] = [];

  whole: Record<string, unknown> | undefined;

  failureOut: readonly [number, Record<string, unknown>] | undefined;

  replies: Reply[] = [{ events: [{ kind: "text", index: 0, text: "ok" }, { kind: "content_stop", index: 0 }, { kind: "message_stop", stopReason: "end_turn" }, { kind: "usage", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] } }] }];

  model: GatewayModel | undefined;

  gateway: AiModelGateway | undefined;

  endpointEnv: Readonly<Record<string, string>> | undefined;

  stopEndpoint: (() => Promise<void>) | undefined;

  answer: Answer | undefined;

  turn: CliTurn | undefined;

  async dispose(): Promise<void> {
    await this.gateway?.stop();
    await this.stopEndpoint?.();
  }
}

export const gatewaySteps = new StepRegistry<GatewayWorld>();
const steps = gatewaySteps;

function codecNamed(name: string): IGatewayCodec {
  const found = CODECS.find((codec) => codec.name === name);
  if (found === undefined) {
    throw new Error(`no codec ${name}`);
  }
  return found;
}

const ENCODE = { messageId: "id_test", model: "test-model", created: 1_700_000_000 } as const;

/** A frame of server-sent events: its `event:` name (`data` when it has none) and its `data:` text. */
type Frame = { readonly event: string; readonly data: string };

function framesOf(text: string): Frame[] {
  return text
    .split("\n\n")
    .filter((frame) => frame.trim().length > 0)
    .map((frame) => ({ event: /^event: (.*)$/m.exec(frame)?.[1] ?? "data", data: /^data: (.*)$/m.exec(frame)?.[1] ?? "" }));
}

/**
 * Each wanted line is an event name and, after a space, the JSON its data must contain (a partial match: objects by their
 * keys, lists by position and length); the events and the lines are the same in number.
 */
function expectFrames(actual: readonly Frame[], expected: string): void {
  const wanted = lines(expected);
  expect(actual.map((frame) => frame.event)).toEqual(wanted.map((line) => line.split(" ")[0] as string));
  wanted.forEach((line, at) => {
    const rest = line.slice(line.indexOf(" ") + 1);
    const frame = actual[at] as Frame;
    if (rest === "[DONE]") {
      expect(frame.data).toBe("[DONE]");
    } else if (line.includes(" ")) {
      expect(JSON.parse(frame.data)).toMatchObject(JSON.parse(rest) as Record<string, unknown>);
    }
  });
}

type ChatMessage = ChatRequest["messages"][number];

/** The text of a chat message's content: a string, or the text parts joined. */
function textOf(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  return Array.isArray(content) ? content.map((part: { type?: string; text?: string }) => (part.type === "text" ? (part.text ?? "") : "")).join("") : "";
}

/** The messages a decoded request (the transcript's form) holds, as lines: `user: text "hi"`, `assistant: tool_use name {...} (id)`, `tool: tool_result id ok "out"`. */
function describe(messages: readonly AiMessage[]): string[] {
  return messages.flatMap((message) =>
    message.content.map((part) => {
      const role = message.role.value;
      if (part.kind === "text") {
        return `${role}: text ${JSON.stringify(part.text)}`;
      }
      if (part.kind === "tool_use") {
        return `${role}: tool_use ${part.name} ${JSON.stringify(part.input)} (${part.toolUseId})`;
      }
      if (part.kind === "tool_result") {
        return `${role}: tool_result ${part.toolUseId} ${part.isError ? "error" : "ok"} ${JSON.stringify(part.output)}`;
      }
      if (part.kind === "file") {
        return `${role}: file ${part.mediaType}`;
      }
      return `${role}: ${part.kind}`;
    }),
  );
}

/** The same lines for what the model was sent: the chat messages after the system one. */
function describeChat(messages: readonly ChatMessage[]): string[] {
  return messages
    .filter((message) => message.role !== "system")
    .flatMap((message) => {
      if (message.role === "tool") {
        const result = message as { tool_call_id: string; content: unknown; is_error?: boolean };
        return [`tool: tool_result ${result.tool_call_id} ${result.is_error === true ? "error" : "ok"} ${JSON.stringify(textOf(result.content))}`];
      }
      const lines: string[] = [];
      const text = textOf((message as { content?: unknown }).content);
      if (text) {
        lines.push(`${message.role}: text ${JSON.stringify(text)}`);
      }
      for (const call of (message as { tool_calls?: { id: string; function: { name: string; arguments: string } }[] }).tool_calls ?? []) {
        lines.push(`${message.role}: tool_use ${call.function.name} ${JSON.stringify(JSON.parse(call.function.arguments))} (${call.id})`);
      }
      return lines;
    });
}

function toolNamesOf(request: ChatRequest): string[] {
  return (request.tools ?? []).map((tool) => (tool as { function: { name: string } }).function.name);
}

function lines(docstring: string): string[] {
  return docstring.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
}

function json(docstring: string): unknown {
  return JSON.parse(docstring);
}

// ── decode ─────────────────────────────────────────────────────────────────────

steps.step("a request in the {string} format:", (world: GatewayWorld, _codec: string, body: string) => {
  world.request = json(body);
});

steps.step("the {string} codec decodes it", (world: GatewayWorld, codec: string) => {
  try {
    world.decoded = codecNamed(codec).decode(world.request);
    world.refused = undefined;
  } catch (error) {
    world.refused = (error as Error).message;
    world.decoded = undefined;
  }
});

steps.step("the conversation is:", (world: GatewayWorld, expected: string) => {
  expect(world.refused).toBeUndefined();
  expect(describe(world.decoded!.messages)).toEqual(lines(expected));
});

steps.step("the system text is {string}", (world: GatewayWorld, expected: string) => {
  expect(world.decoded!.system).toBe(expected === "nothing" ? null : expected.replaceAll("\\n", "\n"));
});

steps.step("the tools are {string}", (world: GatewayWorld, expected: string) => {
  expect(world.decoded!.tools.map((tool) => tool.name).join(", ")).toBe(expected === "none" ? "" : expected);
});

steps.step("the request settings include:", (world: GatewayWorld, expected: string) => {
  const wanted = json(expected) as Record<string, unknown>;
  const actual = { ...world.decoded!.knobs, maxTokens: world.decoded!.maxTokens, stream: world.decoded!.stream, includeUsage: world.decoded!.includeUsage };
  expect(actual).toMatchObject(wanted);
});

steps.step("the request is refused saying {string}", (world: GatewayWorld, message: string) => {
  expect(world.refused ?? "").toContain(message);
});

// ── encode ─────────────────────────────────────────────────────────────────────

steps.step("the model streams:", (world: GatewayWorld, yaml: string) => {
  world.stream = Bun.YAML.parse(yaml) as AiDelta[];
  world.failure = undefined;
});

steps.step("the model's stream ends in the {string} error {string}", (world: GatewayWorld, kind: string, message: string) => {
  world.failure = aiCallError({ kind, code: "boom", message, retryable: false } as Parameters<typeof aiCallError>[0]);
});

steps.step("the call fails with the {string} error {string} coded {string}, retryable {string}", (world: GatewayWorld, kind: string, message: string, code: string, retryable: string) => {
  world.failure = aiCallError({ kind, code, message, retryable: retryable === "yes" } as Parameters<typeof aiCallError>[0]);
});

async function collect(codec: IGatewayCodec, events: AsyncIterable<AiStreamEvent>, options: Record<string, unknown>): Promise<string> {
  const decoder = new TextDecoder();
  let out = "";
  for await (const chunk of codec.encodeStream(events, { ...ENCODE, ...options })) {
    out += decoder.decode(chunk);
  }
  return out;
}

async function* streamOf(world: GatewayWorld): AsyncGenerator<AiStreamEvent, void, undefined> {
  yield* world.stream;
  yield world.failure ?? generationOf(world.stream);
}

steps.step("the answer is encoded as a {string} stream", async (world: GatewayWorld, codec: string) => {
  world.frames = framesOf(await collect(codecNamed(codec), streamOf(world), {}));
});

steps.step("the answer is encoded as a {string} stream that reports usage", async (world: GatewayWorld, codec: string) => {
  world.frames = framesOf(await collect(codecNamed(codec), streamOf(world), { includeUsage: true }));
});

steps.step("the answer is encoded as a {string} message", (world: GatewayWorld, codec: string) => {
  world.whole = codecNamed(codec).encodeMessage(generationOf(world.stream), ENCODE);
});

steps.step("the failure is encoded as {string}", (world: GatewayWorld, codec: string) => {
  world.failureOut = codecNamed(codec).errorBody(world.failure!);
});

steps.step("the stream events are:", (world: GatewayWorld, expected: string) => {
  expectFrames(world.frames, expected);
});

steps.step("the message is:", (world: GatewayWorld, expected: string) => {
  expect(world.whole).toEqual(json(expected) as Record<string, unknown>);
});

steps.step("the failure is the status {int} with the body:", (world: GatewayWorld, status: number, expected: string) => {
  expect(world.failureOut![0]).toBe(status);
  expect(world.failureOut![1]).toEqual(json(expected) as Record<string, unknown>);
});

// ── the server ─────────────────────────────────────────────────────────────────

steps.step("the model replies:", (world: GatewayWorld, yaml: string) => {
  world.replies = Bun.YAML.parse(yaml) as Reply[];
});

async function start(world: GatewayWorld, address: string, routes: Record<string, string>): Promise<void> {
  world.model = new GatewayModel(world.replies);
  world.gateway = await startModelGateway(world.model, address, { routes });
}

steps.step("a gateway serving {string}", async (world: GatewayWorld, address: string) => {
  await start(world, address, {});
});

steps.step("a gateway serving {string} with the route {string} to {string}", async (world: GatewayWorld, address: string, name: string, target: string) => {
  await start(world, address, { [name]: target });
});

type Sent = { readonly token?: string | null; readonly header?: "authorization" | "x-api-key"; readonly method?: string };

async function send(world: GatewayWorld, path: string, body: string | null, sent: Sent = {}): Promise<void> {
  const gateway = world.gateway!;
  const token = sent.token === undefined ? gateway.token : sent.token;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) {
    headers[sent.header ?? "authorization"] = sent.header === "x-api-key" ? token : `Bearer ${token}`;
  }
  const response = await fetch(`${gateway.url}${path}`, { method: sent.method ?? "POST", headers, ...(body === null ? {} : { body }) });
  world.answer = { status: response.status, type: response.headers.get("content-type") ?? "", text: await response.text() };
}

steps.step("I post to {string}:", async (world: GatewayWorld, path: string, body: string) => {
  await send(world, path, body);
});

steps.step("I post to {string} with the key header:", async (world: GatewayWorld, path: string, body: string) => {
  await send(world, path, body, { header: "x-api-key" });
});

steps.step("I post to {string} with the token {string}:", async (world: GatewayWorld, path: string, token: string, body: string) => {
  await send(world, path, body, { token });
});

steps.step("I post to {string} without a token:", async (world: GatewayWorld, path: string, body: string) => {
  await send(world, path, body, { token: null });
});

steps.step("I get {string}", async (world: GatewayWorld, path: string) => {
  await send(world, path, null, { method: "GET" });
});

steps.step("the answer is the status {int}", (world: GatewayWorld, status: number) => {
  expect(world.answer!.status).toBe(status);
});

steps.step("the answer is {string}", (world: GatewayWorld, type: string) => {
  expect(world.answer!.type).toContain(type);
});

steps.step("the answer body is:", (world: GatewayWorld, expected: string) => {
  expect(JSON.parse(world.answer!.text)).toMatchObject(json(expected) as Record<string, unknown>);
});

steps.step("the answer stream events are:", (world: GatewayWorld, expected: string) => {
  expectFrames(framesOf(world.answer!.text), expected);
});


steps.step("the model saw the conversation:", (world: GatewayWorld, expected: string) => {
  const last = world.model!.asked.at(-1)!;
  expect(describeChat(last.request.messages)).toEqual(lines(expected));
});

steps.step("the model saw the system text {string}", (world: GatewayWorld, expected: string) => {
  const system = world.model!.asked.at(-1)!.request.messages.find((message) => message.role === "system");
  expect(textOf((system as { content?: unknown } | undefined)?.content)).toBe(expected);
});

steps.step("the model saw the tools {string}", (world: GatewayWorld, expected: string) => {
  expect(toolNamesOf(world.model!.asked.at(-1)!.request).join(", ")).toBe(expected);
});

steps.step("the model was called for {string}", (world: GatewayWorld, address: string) => {
  expect(world.model!.asked.map((call) => call.address)).toContain(address);
  expect(world.model!.asked.at(-1)!.address).toBe(address);
});

steps.step("the model was never called", (world: GatewayWorld) => {
  expect(world.model!.asked).toHaveLength(0);
});

steps.step("the model was asked for at most {int} output tokens", (world: GatewayWorld, limit: number) => {
  expect(world.model!.asked.at(-1)!.request).toMatchObject({ max_completion_tokens: limit });
});

// ── the CLIs' own endpoints ────────────────────────────────────────────────────

steps.step("the Claude Code binding starts its endpoint on {string}", async (world: GatewayWorld, address: string) => {
  world.model = new GatewayModel(world.replies);
  const endpoint = await new ClaudeCodeBinding().startModelEndpoint(world.model, address);
  world.endpointEnv = endpoint.env;
  world.stopEndpoint = () => endpoint.stop();
});

steps.step("the Codex binding starts its endpoint on {string}", async (world: GatewayWorld, address: string) => {
  world.model = new GatewayModel(world.replies);
  const endpoint = await new CodexBinding().startModelEndpoint(world.model, address);
  world.endpointEnv = endpoint.env;
  world.stopEndpoint = () => endpoint.stop();
});

steps.step("the CLI's environment names the endpoint and carries the token", (world: GatewayWorld) => {
  const env = world.endpointEnv!;
  expect(env["ANTHROPIC_BASE_URL"] ?? env["ATLAS_GATEWAY_TOKEN"]).toBeTruthy();
});

async function post(world: GatewayWorld, url: string, token: string, path: string, body: string): Promise<void> {
  const response = await fetch(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body });
  world.answer = { status: response.status, type: response.headers.get("content-type") ?? "", text: await response.text() };
}

steps.step("Claude Code posts to the endpoint {string}:", async (world: GatewayWorld, path: string, body: string) => {
  const env = world.endpointEnv!;
  await post(world, env["ANTHROPIC_BASE_URL"]!, env["ANTHROPIC_AUTH_TOKEN"]!, path, body);
});

steps.step("Codex posts to the endpoint {string}:", async (world: GatewayWorld, path: string, body: string) => {
  const env = world.endpointEnv!;
  const config = readFileSync(join(env["CODEX_HOME"]!, "config.toml"), "utf-8");
  const base = /base_url = "([^"]+)"/.exec(config)![1]!;
  await post(world, base.replace(/\/v1$/, ""), env["ATLAS_GATEWAY_TOKEN"]!, path, body);
});

steps.step("the Codex home holds a config for one provider on the Responses wire", (world: GatewayWorld) => {
  const config = readFileSync(join(world.endpointEnv!["CODEX_HOME"]!, "config.toml"), "utf-8");
  expect(config).toContain('model_provider = "atlas"');
  expect(config).toContain('wire_api = "responses"');
  expect(config).toContain('env_key = "ATLAS_GATEWAY_TOKEN"');
  expect(config).not.toContain(world.endpointEnv!["ATLAS_GATEWAY_TOKEN"]!);
});

steps.step("stopping the endpoint removes the Codex home", async (world: GatewayWorld) => {
  const home = world.endpointEnv!["CODEX_HOME"]!;
  expect(existsSync(home)).toBe(true);
  await world.stopEndpoint!();
  world.stopEndpoint = undefined;
  expect(existsSync(home)).toBe(false);
});


// ── a real CLI through the gateway ─────────────────────────────────────────────

/** What a scenario that runs a real CLI keeps of the turn. */
export type CliTurn = { answer: string; outcome: string; route: string | null; version: string | null };

steps.step("the real codex CLI runs a turn on {string}: {string}", async (world: GatewayWorld, address: string, prompt: string) => {
  const { AiAgent } = await import("@agent-harness/agent/Agent");
  const { CliHarness } = await import("@agent-harness/agent/harness/cli/index");
  const { aiAgentResponseOutputText } = await import("@agent-harness/agent/Response");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const work = mkdtempSync(join(tmpdir(), "codex-live-"));
  world.model = new GatewayModel(world.replies);
  const harness = new CliHarness(new CodexBinding(), { cwd: work, model: address });
  try {
    const agent = new AiAgent("worker", { model: address, client: world.model, harness, instructions: "Be brief.", approver: async () => true } as never);
    const response = await agent.request(prompt);
    world.turn = {
      answer: aiAgentResponseOutputText(response) ?? "",
      outcome: String((response as unknown as { outcome?: unknown }).outcome ?? ""),
      route: harness.routeDescription,
      version: null,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

steps.step("the turn's answer is {string}", (world: GatewayWorld, expected: string) => {
  expect(world.turn!.answer).toBe(expected);
});

steps.step("the turn ran through the model gateway", (world: GatewayWorld) => {
  expect(world.turn!.route ?? "").toContain("through the model gateway");
});

steps.step("the model was offered the tool {string}", (world: GatewayWorld, name: string) => {
  expect(toolNamesOf(world.model!.asked.at(-1)!.request)).toContain(name);
});

steps.step("the model was not offered the tool {string}", (world: GatewayWorld, name: string) => {
  expect(toolNamesOf(world.model!.asked.at(-1)!.request)).not.toContain(name);
});

steps.step("the model's first message was {string}", (world: GatewayWorld, expected: string) => {
  const first = world.model!.asked[0]!.request.messages.find((message) => message.role !== "system")!;
  expect(textOf((first as { content?: unknown }).content)).toContain(expected);
});

steps.step("the model was given a result for the call {string}", (world: GatewayWorld, id: string) => {
  const last = world.model!.asked.at(-1)!.request.messages;
  expect(last.some((message) => message.role === "tool" && (message as { tool_call_id: string }).tool_call_id === id)).toBe(true);
});

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import {
  type AiCallError,
  type IAiGenerator,
  toChatRequest,
  isAiCallError,
  AiMessageSchema,
  AiRole,
  type AiMessage,
  type ChatRequest,
  type AiStreamEvent,
} from "@agent-harness/core/Authoring";
import { aiConversationIssue } from "@agent-harness/core/generation/Transcript";
import { aiMessageCachePoints } from "@agent-harness/core/Messages";
import { AiParameter, supports } from "@agent-harness/core/models/Capabilities";
import type { AiModelCapabilities } from "@agent-harness/core/models/Capabilities";
import { GatewayRequestError, withContent } from "./Codec";
import type { EncodeOptions, GatewayRequest, IGatewayCodec } from "./Codec";
import { anthropicCodec, openAiChatCodec, openAiResponsesCodec } from "./codecs";


export const MAX_CACHE_POINTS = 2;

const TOKEN_BYTES = 32;

export const CODECS: readonly IGatewayCodec[] = [anthropicCodec, openAiChatCodec, openAiResponsesCodec];

export type GatewayRequestLog = {
  readonly codec: string;
  readonly model: string;
  readonly address: string;
  readonly stream: boolean;
  readonly maxTokens: number | null;
  readonly toolCount: number;
  readonly toolNames: readonly string[];
};

export type GatewayOptions = {
  readonly log?: (request: GatewayRequestLog) => void;
  readonly routes?: Readonly<Record<string, string>>;
  readonly codecs?: readonly IGatewayCodec[];
};

export class AiModelGateway {
  readonly url: string;
  readonly #token: string;
  readonly #stop: () => Promise<void>;

  constructor(url: string, token: string, stop: () => Promise<void>) {
    this.url = url;
    this.#token = token;
    this.#stop = stop;
  }

  get token(): string {
    return this.#token;
  }

  async stop(): Promise<void> {
    await this.#stop();
  }

  toJSON(): { readonly url: string } {
    return { url: this.url };
  }
}

export async function startModelGateway(
  generator: IAiGenerator,
  address: string,
  options: GatewayOptions = {},
): Promise<AiModelGateway> {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  const app = new App(generator, address, options.codecs ?? CODECS, options.routes ?? {}, options.log ?? debugSink());
  const server = Bun.serve({
    hostname: "127.0.0.1",
    idleTimeout: 255,
    port: 0,
    fetch: (request: Request): Promise<Response> => guarded(request, token, app),
  });
  const url = `http://127.0.0.1:${server.port}`;
  return new AiModelGateway(url, token, async () => {
    await server.stop(true);
  });
}

function debugSink(): ((request: GatewayRequestLog) => void) | null {
  if (!(process.env["MODEL_GATEWAY_DEBUG"] ?? process.env["MESSAGES_ENDPOINT_DEBUG"])) {
    return null;
  }
  return (request) =>
    console.debug(
      `[model-gateway] ${request.codec}: model=${request.model} address=${request.address} stream=${request.stream} max_tokens=${request.maxTokens} tools=${request.toolCount} [${request.toolNames.join(", ")}]`,
    );
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function same(given: string, wanted: string): boolean {
  return timingSafeEqual(digest(given), digest(wanted));
}

async function guarded(request: Request, token: string, app: App): Promise<Response> {
  const bearer = same(request.headers.get("authorization") ?? "", `Bearer ${token}`);
  const key = same(request.headers.get("x-api-key") ?? "", token);
  if (!(bearer || key)) {
    return app.refuse(request, 401, "no");
  }
  return app.handle(request);
}

function respond(status: number, body: Readonly<Record<string, unknown>>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function canceller(call: unknown): (reason: string) => void {
  const cancel = (call as { cancel?: unknown }).cancel;
  return typeof cancel === "function" ? (reason: string): void => void cancel.call(call, reason) : (): void => undefined;
}

function pathOf(request: Request): string {
  return new URL(request.url).pathname.replace(/\/+$/, "");
}

const ID_PREFIX: Readonly<Record<string, string>> = { anthropic: "msg", "openai-chat": "chatcmpl", "openai-responses": "resp" };

class App {
  constructor(
    private readonly generator: IAiGenerator,
    private readonly address: string,
    private readonly codecs: readonly IGatewayCodec[],
    private readonly routes: Readonly<Record<string, string>>,
    private readonly log: ((request: GatewayRequestLog) => void) | null,
  ) {}

  private codecFor(path: string): IGatewayCodec | undefined {
    return this.codecs.find((codec) => codec.paths.includes(path) || codec.countPath === path);
  }

  refuse(request: Request, status: 401 | 404, message: string): Response {
    const codec = this.codecFor(pathOf(request)) ?? this.codecs[0];
    return respond(status, codec === undefined ? { error: message } : codec.statusBody(status, message));
  }

  async handle(request: Request): Promise<Response> {
    const path = pathOf(request);
    const codec = this.codecFor(path);
    if (request.method !== "POST" || codec === undefined) {
      return this.refuse(request, 404, path);
    }
    let body: unknown;
    try {
      const text = await request.text();
      body = JSON.parse(text || "null");
    } catch {
      return respond(400, codec.requestErrorBody("the body is not JSON"));
    }
    if (path === codec.countPath && codec.estimate !== undefined) {
      const sized = typeof body === "object" && body !== null && !Array.isArray(body) ? body : {};
      return respond(200, { input_tokens: codec.estimate(sized as Record<string, unknown>) });
    }
    let decoded: GatewayRequest;
    let chat: ChatRequest | AiCallError;
    const address = this.addressFor(body);
    try {
      decoded = codec.decode(body);
      chat = await this.chatRequest(codec, decoded, address);
    } catch (error) {
      if (error instanceof GatewayRequestError) {
        return respond(400, codec.requestErrorBody(error.message));
      }
      throw error;
    }
    this.log?.({
      codec: codec.name,
      model: decoded.model,
      address,
      stream: decoded.stream,
      maxTokens: decoded.maxTokens,
      toolCount: decoded.tools.length,
      toolNames: decoded.tools.map((tool) => tool.name),
    });
    if (isAiCallError(chat)) {
      return this.failed(codec, chat);
    }
    const options: EncodeOptions = {
      messageId: `${ID_PREFIX[codec.name] ?? "id"}_${randomBytes(12).toString("hex")}`,
      model: decoded.model || address,
      includeUsage: decoded.includeUsage,
      ...(decoded.namespaces === undefined ? {} : { namespaces: decoded.namespaces }),
    };
    if (!decoded.stream) {
      const call = this.generator.generate(chat);
      const stop = canceller(call);
      const gone = (): void => stop("the CLI's request ended");
      request.signal.addEventListener("abort", gone, { once: true });
      const answer = await call;
      request.signal.removeEventListener("abort", gone);
      return isAiCallError(answer) ? this.failed(codec, answer) : respond(200, codec.encodeMessage(answer, options));
    }
    return this.streamed(codec, request, chat, options);
  }

  private failed(codec: IGatewayCodec, error: AiCallError): Response {
    const [status, body] = codec.errorBody(error);
    return respond(status, body);
  }

  private addressFor(body: unknown): string {
    const name = typeof body === "object" && body !== null ? (body as { model?: unknown }).model : undefined;
    return typeof name === "string" && Object.hasOwn(this.routes, name) ? (this.routes[name] as string) : this.address;
  }

  private async chatRequest(codec: IGatewayCodec, request: GatewayRequest, address: string): Promise<ChatRequest | AiCallError> {
    const capabilities = await this.generator.capabilities(address);
    if (isAiCallError(capabilities)) {
      return capabilities;
    }
    const settings = await this.generator.textSettings(address, knobs(request, capabilities));
    if (isAiCallError(settings)) {
      return settings;
    }
    const system = request.system
      ? AiMessageSchema.parse({ role: AiRole.SYSTEM, content: [{ kind: "text", text: request.system }] })
      : null;
    const messages = cached(request, capabilities);
    const issue = aiConversationIssue({ system, messages, tools: request.tools });
    if (issue !== null) {
      throw new GatewayRequestError(`not a conversation the model can be sent: ${issue} (${codec.name})`);
    }
    const built = toChatRequest({ system, messages, tools: request.tools, settings });
    if (!built.ok) {
      throw new GatewayRequestError(`not a conversation the model can be sent: ${built.error.field}: ${built.error.message} (${codec.name})`);
    }
    return built.value;
  }

  private async streamed(codec: IGatewayCodec, request: Request, chat: ChatRequest, options: EncodeOptions): Promise<Response> {
    const call = this.generator.stream(chat);
    const stop = canceller(call);
    const iterator = call[Symbol.asyncIterator]();
    const ended = (): void => stop("the CLI's request ended");
    request.signal.addEventListener("abort", ended, { once: true });
    const first = await iterator.next();
    if (!first.done && isAiCallError(first.value)) {
      ended();
      return this.failed(codec, first.value);
    }
    async function* chained(): AsyncGenerator<AiStreamEvent, void, undefined> {
      try {
        if (!first.done) {
          yield first.value;
        }
        for (;;) {
          const next = await iterator.next();
          if (next.done) {
            return;
          }
          yield next.value;
        }
      } finally {
        ended();
      }
    }
    const out = codec.encodeStream(withContent(chained()), options);
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller): Promise<void> {
        const next = await out.next();
        if (next.done) {
          controller.close();
        } else {
          controller.enqueue(next.value);
        }
      },
      async cancel(): Promise<void> {
        ended();
        await out.return();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
  }
}

function knobs(request: GatewayRequest, capabilities: AiModelCapabilities): Record<string, unknown> {
  const values: Record<string, unknown> = { ...request.knobs };
  const ceiling = capabilities.output.maxTokens;
  const wanted = request.maxTokens ?? ceiling;
  if (wanted !== null && wanted !== undefined) {
    values.maxOutputTokens = ceiling === null || ceiling === undefined ? wanted : Math.min(wanted, ceiling);
  }
  if (!supports(capabilities, AiParameter.Temperature)) {
    delete values.temperature;
  }
  if (!supports(capabilities, AiParameter.TopP)) {
    delete values.topP;
  }
  if (request.tools.length === 0) {
    delete values.toolChoice;
  }
  return values;
}

function cached(request: GatewayRequest, capabilities: AiModelCapabilities): readonly AiMessage[] {
  if (!capabilities.input.cachePoints) {
    return request.messages;
  }
  const takes = new Set<AiRole>([AiRole.USER, AiRole.ASSISTANT]);
  if (capabilities.input.cacheAfterToolResults) {
    takes.add(AiRole.TOOL);
  }
  const marked = [...request.cached]
    .sort((a, b) => a - b)
    .filter((at) => {
      const message = request.messages[at];
      return message !== undefined && takes.has(message.role);
    })
    .slice(-MAX_CACHE_POINTS);
  const messages = [...request.messages];
  for (const at of marked) {
    const message = messages[at];
    if (message !== undefined && aiMessageCachePoints(message).length === 0) {
      messages[at] = AiMessageSchema.parse({ ...message, content: [...message.content, { kind: "cache_point" }] });
    }
  }
  return messages;
}

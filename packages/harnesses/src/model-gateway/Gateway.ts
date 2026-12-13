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
} from "@agent-harness/core";
import { aiConversationIssue } from "@agent-harness/core/generation/Transcript";
import { aiMessageCachePoints } from "@agent-harness/core/Messages";
import { AiParameter, supports } from "@agent-harness/core/models/Capabilities";
import type { AiModelCapabilities } from "@agent-harness/core/models/Capabilities";
import { GatewayRequestError, withContent } from "./Codec";
import type { EncodeOptions, GatewayRequest, IGatewayCodec } from "./Codec";
import { anthropicCodec, openAiChatCodec, openAiResponsesCodec } from "./codecs";

/**
 * A model behind a local gateway, for a CLI that speaks only one vendor's API: Claude Code (Anthropic Messages) or Codex
 * (OpenAI Responses), run on any model reached through our own client.
 *
 * `startModelGateway(generator, address, options)` serves, on `127.0.0.1` and a port the system picks (`Bun.serve`, port 0),
 * behind a per-turn token, for as long as the turn lasts:
 *
 * | Path | Codec | Spoken by |
 * |---|---|---|
 * | `POST /v1/messages`, `POST /v1/messages/count_tokens` | `anthropic` | Claude Code |
 * | `POST /v1/chat/completions` | `openai-chat` | OpenAI-compatible clients |
 * | `POST /v1/responses` | `openai-responses` | Codex |
 *
 * Each request is decoded by its path's codec to the canonical form (the transcript's parts, built into a `ChatRequest`), bound to the model it names
 * (`options.routes` maps a name the CLI sends to a `<provider>:<model>` address; any other name is `address`, the turn's
 * own model) through the agent's client, and the answer is encoded back in the same format. So the call is the client's:
 * its region, retries, cache points and reasoning rules, the same as agent-kit's own loop on that model. The CLI cannot
 * name a model that is not in `routes`: it can never spend on one nobody chose.
 *
 * What the model's capabilities decide, per request:
 *
 * - `maxTokens` is capped at the model's output ceiling (left to the model's default when the format sets none);
 *   `temperature` and `topP` are sent only to a model that takes them (Claude 5.5, Kimi K3 and Grok 4.7 reject them); a
 *   forced tool choice only with tools declared.
 * - Cache points go where Claude Code marked `cache_control`, at most `MAX_CACHE_POINTS` (the last ones), never on tool
 *   results for a model that refuses one there (`cacheAfterToolResults`: GLM 5.3), and none for a model without them. The
 *   OpenAI formats mark none.
 *
 * A failure before the stream begins is an HTTP error in the format's own shape (Claude Code retries 429 and 529 and
 * compacts on "prompt is too long"; OpenAI clients retry 429 and 5xx); one after it began is the format's own error event.
 * A client that goes away stops the model: the stream is closed, which cancels the call.
 *
 * The gateway is not the agent's turn: nothing here is recorded or spent. What the CLI ran is reported by the CLI itself
 * (its stream and its usage), as on any route.
 */

/** Converse takes four per request; the CLI's own marks on the system prompt cannot be placed here. */
export const MAX_CACHE_POINTS = 2;

const TOKEN_BYTES = 32;

/** Every codec, in the order they are tried by path. */
export const CODECS: readonly IGatewayCodec[] = [anthropicCodec, openAiChatCodec, openAiResponsesCodec];

/**
 * One request the gateway served, as it is reported at debug level: which codec, which model it asked for and which address
 * served it, and the names of the tools the CLI offered the model (what a CLI that never calls one of ours is diagnosed from).
 * Never the prompt, the tool arguments or the token.
 */
export type GatewayRequestLog = {
  readonly codec: string;
  readonly model: string;
  readonly address: string;
  readonly stream: boolean;
  readonly maxTokens: number | null;
  readonly toolCount: number;
  readonly toolNames: readonly string[];
};

/** What a gateway is started with besides the model it serves. */
export type GatewayOptions = {
  /**
   * Told of each request that was decoded (debug level, nothing by default). With `MODEL_GATEWAY_DEBUG` set and no `log`, the same
   * report goes to `console.debug`, so a host or a person can see what was offered without a code change.
   */
  readonly log?: (request: GatewayRequestLog) => void;
  /** A model name the CLI sends -> the `<provider>:<model>` address it is served by. Any other name is the turn's own. */
  readonly routes?: Readonly<Record<string, string>>;
  /** The codecs to serve (all by default). */
  readonly codecs?: readonly IGatewayCodec[];
};

/** A running gateway: where it is, the token a request must carry, and how to stop it. */
export class AiModelGateway {
  readonly url: string;
  readonly #token: string;
  readonly #stop: () => Promise<void>;

  constructor(url: string, token: string, stop: () => Promise<void>) {
    this.url = url;
    this.#token = token;
    this.#stop = stop;
  }

  /** The per-turn secret: never printed (`toJSON` leaves it out). */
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

/**
 * The gateway for `address` (a `<provider>:<model>` the generator resolves), running until `stop()`. It listens on the
 * loopback interface only.
 */
export async function startModelGateway(
  generator: IAiGenerator,
  address: string,
  options: GatewayOptions = {},
): Promise<AiModelGateway> {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  const app = new App(generator, address, options.codecs ?? CODECS, options.routes ?? {}, options.log ?? debugSink());
  const server = Bun.serve({
    hostname: "127.0.0.1",
    // a model that is slow to its first byte (a long prompt on a local model) must not be cut at Bun's default of 10 s idle
    idleTimeout: 255,
    port: 0,
    fetch: (request: Request): Promise<Response> => guarded(request, token, app),
  });
  const url = `http://127.0.0.1:${server.port}`;
  return new AiModelGateway(url, token, async () => {
    // A stream still open when the turn ends must not hold its teardown.
    await server.stop(true);
  });
}

/** The default sink: `console.debug`, and only when `MODEL_GATEWAY_DEBUG` (or the older `MESSAGES_ENDPOINT_DEBUG`) is set. */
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

/** Whether `given` is `wanted`, compared in constant time (both are hashed to one length first). */
function same(given: string, wanted: string): boolean {
  return timingSafeEqual(digest(given), digest(wanted));
}

/**
 * `app` behind the token, as the CLIs send it: `Authorization: Bearer` (Claude Code's `ANTHROPIC_AUTH_TOKEN`, Codex's
 * `env_key`, an OpenAI client's API key) or `x-api-key` (Anthropic's SDK).
 */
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

/** Stops the call behind a stream or a generation, when it is one that can be stopped (`AiCall`; a fake has nothing). */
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

  /** A `401` or `404` in the format of the path asked for (the first codec's when the path is unknown). */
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

  /** The address a request is served by: the one `routes` gives its model name, else the turn's own. */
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
      // Refused before anything was said: an HTTP error the CLI can retry.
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
        // Closed early (the client went away, the turn ended), the call is canceled, so the model stops.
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
        // A generator cannot be closed while it awaits: stop the model first so the wait ends.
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

/** The messages, with a cache point after each Claude Code marked, as the model allows. */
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

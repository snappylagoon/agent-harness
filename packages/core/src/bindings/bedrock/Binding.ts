/**
 * `BedrockConverseBinding`: text through Bedrock Converse, the path the platform runs on today, and embeddings through
 * `InvokeModel`, one family map each in `Embeddings.ts`.
 *
 * Built from a provider's `connection`: `{"region": "eu-west-1", "profile": null, "connect_timeout": 10,
 * "read_timeout": 900, "reasoning_display": "summarized"}`. `reasoning_display` is how Claude's adaptive thinking comes
 * back: `summarized` shows it, `omitted` returns it signed and empty. Credentials are the ambient AWS chain (task role,
 * SSO profile), so a Bedrock provider carries no `credentialRef`. The model id is the provider-relative wire id, an
 * inference profile such as `eu.anthropic.claude-sonnet-4-6`, which is region-coupled by nature.
 */

import {
  BedrockRuntimeClient,
  ConverseStreamCommand,
  InvokeModelCommand,
} from "@aws-sdk/client-bedrock-runtime";
import type { ConverseStreamCommandInput } from "@aws-sdk/client-bedrock-runtime";

import { systemClock } from "../../Clock";
import type { Clock } from "../../Clock";
import type { AiCallError } from "../../Errors";
import { BINDING_SHAPE_CHAT } from "../../Execution";
import type { ChatRoute, ChatStreamItem, EmbedRequest, IAiBinding } from "../../Execution";
import { AiTurnSchema, AiStopReason, AiUsageSchema, isAiCallError } from "../../generation/Result";
import { callErrorOfChat, chatPieces } from "../../converters/Boundary";
import { bedrockCacheWrite1hTokens, bedrockError, createBedrockConverter } from "../../converters/bedrock";
import type { BedrockConverter } from "../../converters/bedrock";
import { BEDROCK_CONVERTER_ID } from "../../converters/bedrock/Wire";
import type { AiTurn } from "../../generation/Result";
import type { ChatRequest } from "../../converters/Converter";
import { AiMessageSchema, AiRole } from "../../Messages";
import type { AiProvider } from "../../models/Catalogue";
import { streamWithRetry, withRetry } from "../Retry";
import type { Wire } from "../../converters/bedrock/Wire";
import * as embed from "./Embeddings";
import { requestError, transportError } from "../Errors";
import { pump } from "./Stream";
import { AiErrorCode } from "../../ErrorCodes";


/** The part of `BedrockRuntimeClient` the binding uses, so a fake can stand in for it. */
export interface IBedrockRuntime {
  send(command: unknown, options?: { abortSignal?: AbortSignal }): Promise<unknown>;
}

export type BedrockConverseOptions = {
  readonly profile?: string | null;
  /** Seconds. */
  readonly connectTimeout?: number;
  /** Seconds. */
  readonly readTimeout?: number;
  readonly attempts?: number;
  readonly reasoningDisplay?: string;
  readonly clock?: Clock;
  readonly client?: IBedrockRuntime;
};

type InvokeAnswer = { readonly response: Wire; readonly headers: Readonly<Record<string, string>> };

/** What `bedrockRuntimeClient` takes beside the binding's own options: a test points it at a local server. */
export type BedrockClientOptions = Pick<BedrockConverseOptions, "profile" | "connectTimeout" | "readTimeout"> & {
  readonly endpoint?: string;
  readonly credentials?: { readonly accessKeyId: string; readonly secretAccessKey: string };
};

/**
 * The SDK client of a region. Its request handler is HTTP/2, and giving it our timeouts replaces the handler's defaults, among
 * them `disableConcurrentStreams: true` (a session of its own per request). Without it every call shares one session, and each
 * stream leaves a `timeout` listener on it that is never removed: after about 60 embed calls Node warned
 * `MaxListenersExceededWarning: 11 timeout listeners added to [ClientHttp2Session]` (docs/specs/reports/LIVE_BEDROCK_CHECK.md, defect 11;
 * 200 listeners after 200 calls, 2 after the fix). So the default is kept.
 */
export function bedrockRuntimeClient(region: string, options: BedrockClientOptions = {}): BedrockRuntimeClient {
  return new BedrockRuntimeClient({
    region,
    ...(options.profile ? { profile: options.profile } : {}),
    ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }),
    ...(options.credentials === undefined ? {} : { credentials: options.credentials }),
    // Retry is ours, through the Clock: one attempt from the SDK.
    maxAttempts: 1,
    requestHandler: {
      connectionTimeout: (options.connectTimeout ?? 10) * 1000,
      requestTimeout: (options.readTimeout ?? 900) * 1000,
      disableConcurrentStreams: true,
    },
  });
}

export class BedrockConverseBinding implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;
  private readonly client: IBedrockRuntime;
  private readonly attempts: number;
  private readonly reasoningDisplay: string;
  private readonly clock: Clock;
  /** The provider's wire shapes, translated to and from the chat shape: this binding is transport, signing and retry. */
  private readonly converter: BedrockConverter;

  constructor(region: string, options: BedrockConverseOptions = {}) {
    this.client = options.client ?? bedrockRuntimeClient(region, options);
    const attempts = options.attempts ?? 3;
    if (attempts < 1) {
      throw new Error(`attempts must be at least 1, not ${attempts}`);
    }
    this.attempts = attempts;
    this.reasoningDisplay = options.reasoningDisplay ?? "summarized";
    this.clock = options.clock ?? systemClock;
    this.converter = createBedrockConverter({ reasoningDisplay: this.reasoningDisplay });
  }

  static fromProvider(provider: AiProvider, options: { readonly clock?: Clock } = {}): BedrockConverseBinding {
    const connection = provider.connection;
    if (!connection["region"]) {
      throw new Error(`provider ${JSON.stringify(provider.id)} needs connection.region`);
    }
    return new BedrockConverseBinding(String(connection["region"]), {
      profile: connection["profile"] ? String(connection["profile"]) : null,
      connectTimeout: Number(connection["connect_timeout"] ?? 10),
      readTimeout: Number(connection["read_timeout"] ?? 900),
      attempts: Number(connection["attempts"] ?? 3),
      reasoningDisplay: String(connection["reasoning_display"] ?? "summarized"),
      ...(options.clock !== undefined ? { clock: options.clock } : {}),
    });
  }

  /** Embeddings go through `InvokeModel`: not a chat call, so not the chat interface. */
  async embed(request: EmbedRequest): Promise<AiTurn | AiCallError> {
    return this.embedAll(request, request.settings.modelId);
  }

  /** One vector per input, in order, whatever the family takes per call: a batch is chunked, each chunk is one
   * `InvokeModel` retried on its own, and the usage is summed. */
  private async embedAll(request: EmbedRequest, modelId: string): Promise<AiTurn | AiCallError> {
    const settings = request.settings;
    const family = embed.familyOf(modelId);
    if (isAiCallError(family)) {
      return family;
    }
    const inputs = embed.inputsOf(request.inputs, family);
    if (isAiCallError(inputs)) {
      return inputs;
    }
    const vectors: number[][] = [];
    let tokens = 0;
    for (const chunk of embed.chunks(inputs, family.perCall)) {
      const body = family.body(chunk, settings);
      if (isAiCallError(body)) {
        return body;
      }
      const answer = await withRetry<InvokeAnswer>(() => this.invoke(modelId, body), {
        clock: this.clock,
        attempts: this.attempts,
      });
      if (isAiCallError(answer)) {
        return answer;
      }
      const got = family.vectors(answer.response);
      if (isAiCallError(got)) {
        return got;
      }
      if (got.length !== chunk.length) {
        return transportError(AiErrorCode.EmbeddingCount, `sent ${chunk.length} inputs, got ${got.length} vectors`);
      }
      const counted = embed.inputTokens(answer.headers, answer.response);
      if (isAiCallError(counted)) {
        return counted;
      }
      vectors.push(...got);
      tokens += counted;
    }
    return AiTurnSchema.parse({
      message: AiMessageSchema.parse({
        role: AiRole.ASSISTANT,
        content: vectors.map((vector) => ({ kind: "embedding", vector: vector.map(Number) })),
      }),
      stopReason: AiStopReason.EndTurn,
      usage: AiUsageSchema.parse({ inputTokens: tokens, outputTokens: 0 }),
    });
  }

  private async invoke(modelId: string, body: Wire): Promise<InvokeAnswer | AiCallError> {
    try {
      const command = new InvokeModelCommand({
        modelId,
        body: JSON.stringify(body),
        contentType: "application/json",
        accept: "application/json",
      });
      // The SDK does not surface response headers; the token count of an embedding is one, so read it off the wire.
      let headers: Record<string, string> = {};
      command.middlewareStack.add(
        (next) => async (args) => {
          const result = await next(args);
          const raw = (result.response as { headers?: Record<string, string> }).headers;
          headers = { ...raw };
          return result;
        },
        { step: "deserialize", name: "captureHeaders" },
      );
      const output = (await this.client.send(command)) as { body?: Uint8Array };
      const text = new TextDecoder("utf-8").decode(output.body ?? new Uint8Array());
      try {
        return { response: JSON.parse(text) as Wire, headers };
      } catch (error) {
        return transportError(AiErrorCode.MalformedResponse,
          `Bedrock's answer is not JSON: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } catch (error) {
      return errorOf(error);
    }
  }

  /**
   * Text is always streamed on the wire (a request that is not streamed cannot be stopped, a stream can be closed, which stops the
   * model); the client folds it into one value. A refusal of the converter is a request error under the code it gave it.
   */
  async *stream(request: ChatRequest, route: ChatRoute, signal?: AbortSignal): AsyncGenerator<ChatStreamItem> {
    const converted = this.converter.toProviderRequest(request, {
      model: route.model,
      policy: { requireParameters: route.requireParameters },
      media: new Map(),
      ids: { next: (prefix) => prefix },
    });
    if (!converted.ok) {
      yield requestError(converted.error.code ?? AiErrorCode.UnsupportedSetting, converted.error.message);
      return;
    }
    route.onReport?.(converted.value.report);
    const body = converted.value.body;
    yield* streamWithRetry(() => this.streamOnce(body, route, signal), { clock: this.clock, attempts: this.attempts });
  }

  private async *streamOnce(request: Wire, route: ChatRoute, signal?: AbortSignal): AsyncGenerator<ChatStreamItem> {
    let calls = 0;
    const translator = this.converter.fromProviderStream({
      model: route.model,
      ids: { next: (prefix) => `${prefix}_${(calls += 1) - 1}` },
      id: BEDROCK_CONVERTER_ID,
      created: 0,
    });
    const open = async (abortSignal: AbortSignal): Promise<AsyncIterable<unknown>> => {
      const command = new ConverseStreamCommand(request as unknown as ConverseStreamCommandInput);
      const output = (await this.client.send(command, { abortSignal })) as { stream?: AsyncIterable<unknown> };
      if (output.stream === undefined) {
        throw new Error("Converse returned no stream");
      }
      return output.stream;
    };
    for await (const event of pump(open, signal)) {
      if (event instanceof Error) {
        yield errorOf(event);
        return;
      }
      const frame = event as Wire;
      const stop = (frame["messageStop"] as { stopReason?: string } | undefined)?.stopReason;
      // the chat usage has no slot for the 1-hour cache writes: the raw frame's count rides beside the chunk
      const written1h = bedrockCacheWrite1hTokens((frame["metadata"] as { usage?: Wire } | undefined)?.usage);
      for (const item of chatPieces(translator.push(frame), { providerStop: stop, cacheWrite1hTokens: written1h })) {
        yield item;
        if (isAiCallError(item)) {
          return;
        }
      }
    }
    // the connection ended before the usage arrived: the translator says so, an incomplete answer is never a quiet success
    for (const item of chatPieces(translator.end())) {
      if (isAiCallError(item)) {
        yield item;
        return;
      }
    }
  }
}


const UNREACHABLE = new Set(["ECONNREFUSED", "ENOTFOUND", "ECONNRESET", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"]);

/** A failure from the SDK as one of our errors: a service error by its code, a network error by what it says. */
export function errorOf(exc: unknown): AiCallError {
  const error = exc instanceof Error ? exc : new Error(String(exc));
  const code = (error as { code?: unknown }).code;
  const serviceError = "$fault" in error || "$metadata" in error;
  if (serviceError) {
    return callErrorOfChat(bedrockError({ name: error.name || "ClientError", message: error.message }));
  }
  if (typeof code === "string" && UNREACHABLE.has(code)) {
    return transportError(AiErrorCode.Unreachable, error.message);
  }
  if (error.name === "TimeoutError" || error.name === "RequestTimeout" || code === "ETIMEDOUT") {
    return transportError(AiErrorCode.Timeout, error.message);
  }
  return transportError(error.name || "Error", error.message);
}

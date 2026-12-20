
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


export interface IBedrockRuntime {
  send(command: unknown, options?: { abortSignal?: AbortSignal }): Promise<unknown>;
}

export type BedrockConverseOptions = {
  readonly profile?: string | null;
  readonly connectTimeout?: number;
  readonly readTimeout?: number;
  readonly attempts?: number;
  readonly reasoningDisplay?: string;
  readonly clock?: Clock;
  readonly client?: IBedrockRuntime;
};

type InvokeAnswer = { readonly response: Wire; readonly headers: Readonly<Record<string, string>> };

export type BedrockClientOptions = Pick<BedrockConverseOptions, "profile" | "connectTimeout" | "readTimeout"> & {
  readonly endpoint?: string;
  readonly credentials?: { readonly accessKeyId: string; readonly secretAccessKey: string };
};

export function bedrockRuntimeClient(region: string, options: BedrockClientOptions = {}): BedrockRuntimeClient {
  return new BedrockRuntimeClient({
    region,
    ...(options.profile ? { profile: options.profile } : {}),
    ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }),
    ...(options.credentials === undefined ? {} : { credentials: options.credentials }),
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

  async embed(request: EmbedRequest): Promise<AiTurn | AiCallError> {
    return this.embedAll(request, request.settings.modelId);
  }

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
      const written1h = bedrockCacheWrite1hTokens((frame["metadata"] as { usage?: Wire } | undefined)?.usage);
      for (const item of chatPieces(translator.push(frame), { providerStop: stop, cacheWrite1hTokens: written1h })) {
        yield item;
        if (isAiCallError(item)) {
          return;
        }
      }
    }
    for (const item of chatPieces(translator.end())) {
      if (isAiCallError(item)) {
        yield item;
        return;
      }
    }
  }
}


const UNREACHABLE = new Set(["ECONNREFUSED", "ENOTFOUND", "ECONNRESET", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"]);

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

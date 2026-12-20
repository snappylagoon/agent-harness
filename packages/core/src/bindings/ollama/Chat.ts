
import { repr } from "../../Base";
import { AiCallErrorKind } from "../../Errors";
import type { AiCallError } from "../../Errors";
import { AiErrorCode } from "../../ErrorCodes";
import { ChatErrorType } from "../../converters/Converter";
import type { ChatError, ConversionRefusal, IdSource, ModelRef, ResponseContext } from "../../converters/Converter";
import { usageFromChat } from "../../converters/Usage";
import {
  OLLAMA_CONVERTER_ID,
  ollamaUsage,
  fromOllamaEmbedResponse,
  ollamaErrorMap,
  toOllamaEmbedRequest,
  EMBEDDING_BATCH,
} from "../../converters/ollama";
import type { OllamaModelFacts, OllamaThinking, OllamaWire as Wire } from "../../converters/ollama";
import type { EmbedRequest } from "../../Execution";
import { AiTurnSchema, AiStopReason, aiCallError } from "../../generation/Result";
import type { AiTurn, AiUsage } from "../../generation/Result";
import { AiReasoningEffort } from "../../generation/Settings";
import { AiFileMedium } from "../../Media";
import { AiMessageSchema, AiRole, aiFileMedium } from "../../Messages";
import type { AiContent } from "../../Messages";
import { AiOutputModality, reasoningFromEfforts, textParameterSet } from "../../models/Capabilities";
import { AiProviderModelSchema } from "../../models/Catalogue";
import type { AiProviderModel } from "../../models/Catalogue";
import { requestError, transportError } from "../Errors";

export type { Wire };
export { EMBEDDING_BATCH };

export const DEFAULT_CONTEXT_TOKENS = 16_384;

export const THINKING_EFFORTS: ReadonlySet<AiReasoningEffort> = new Set([AiReasoningEffort.Off, AiReasoningEffort.High]);
const NAMED_LEVELS: readonly AiReasoningEffort[] = [AiReasoningEffort.Low, AiReasoningEffort.Medium, AiReasoningEffort.High];

const DIMENSION_STEPS: readonly number[] = [256, 512, 1024, 2048, 4096];

function idSource(): IdSource {
  let next = 0;
  return {
    next: (prefix) => {
      const id = `${prefix}_${next}`;
      next += 1;
      return id;
    },
  };
}

function modelRef(modelId: string): ModelRef {
  return { provider: OLLAMA_CONVERTER_ID, id: modelId };
}

function responseContext(modelId: string): ResponseContext {
  return { model: modelRef(modelId), ids: idSource(), id: OLLAMA_CONVERTER_ID, created: 0 };
}

export function refused(refusal: ConversionRefusal): AiCallError {
  const code = refusal.field.startsWith("messages") ? AiErrorCode.UnsupportedContent : AiErrorCode.UnsupportedSetting;
  return requestError(code, `${refusal.field}: ${refusal.message}`);
}

export function callErrorOf(error: ChatError): AiCallError {
  const body = error.body.error;
  const code = body.metadata.provider_code ?? `http_${error.status}`;
  const origin = { status: error.status, errorType: body.metadata.error_type };
  if (body.metadata.error_type === ChatErrorType.RateLimitExceeded) {
    return aiCallError({ kind: AiCallErrorKind.Throttle, code, message: body.message, retryable: true, ...origin });
  }
  return aiCallError({ kind: error.retryable ? AiCallErrorKind.Transport : AiCallErrorKind.Request, code, message: body.message, retryable: error.retryable, ...origin });
}


export function embedRequest(request: EmbedRequest, options: { readonly contextTokens: number }): Wire | AiCallError {
  const settings = request.settings;
  const inputs: string[] = [];
  for (const part of request.inputs) {
    const text = asText(part);
    if (text === null) {
      return requestError(AiErrorCode.UnsupportedContent, `an Ollama embedding input is text, not ${repr(part.kind)}`);
    }
    inputs.push(text);
  }
  const converted = toOllamaEmbedRequest(
    { model: settings.modelId, input: inputs, ...(settings.dimensions === undefined ? {} : { dimensions: settings.dimensions }) },
    settings.modelId,
    { contextTokens: options.contextTokens },
  );
  return converted.ok ? converted.value.body : refused(converted.error);
}

function asText(part: AiContent): string | null {
  if (part.kind === "text") {
    return part.text;
  }
  if (part.kind === "file" && aiFileMedium(part) === AiFileMedium.Text && part.source.kind === "bytes") {
    return new TextDecoder("utf-8").decode(part.source.data);
  }
  return null;
}


export function usage(body: Wire, options: { readonly embedding?: boolean } = {}): AiUsage | AiCallError {
  const counted = ollamaUsage(body, options);
  if (counted === null) {
    return transportError(AiErrorCode.MissingUsage, "Ollama's final frame carried no token counts; usage is never guessed");
  }
  return usageFromChat(counted);
}

export function generationFromEmbed(body: Wire, options: { readonly inputs: number }): AiTurn | AiCallError {
  const result = fromOllamaEmbedResponse(body, responseContext(""), { expected: options.inputs });
  if (!result.ok) {
    return callErrorOf(result.error);
  }
  const counted = ollamaUsage(body, { embedding: true });
  if (counted === null) {
    return transportError(AiErrorCode.MissingUsage, "Ollama's final frame carried no token counts; usage is never guessed");
  }
  return AiTurnSchema.parse({
    message: AiMessageSchema.parse({
      role: AiRole.ASSISTANT,
      content: result.value.data.map((item) => ({ kind: "embedding", vector: item.embedding as number[] })),
    }),
    stopReason: AiStopReason.EndTurn,
    usage: usageFromChat(counted),
  });
}


export function errorFromStatus(status: number, text: string, options: { readonly modelId: string }): AiCallError {
  return callErrorOf(ollamaErrorMap({ status, text, modelId: options.modelId }));
}


function record(value: unknown): Wire {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Wire) : {};
}

function thinkingOf(show: Wire, modelId: string, declared: ReadonlySet<string>): OllamaThinking {
  if (!declared.has("thinking")) {
    return "none";
  }
  const architecture = String(record(show["model_info"])["general.architecture"] ?? "");
  return architecture === "gptoss" || modelId.includes("gpt-oss") ? NAMED_LEVELS : "boolean";
}

export function factsFromShow(modelId: string, show: Wire): OllamaModelFacts {
  const declared = new Set(Array.isArray(show["capabilities"]) ? (show["capabilities"] as string[]) : []);
  return { tools: declared.has("tools"), vision: declared.has("vision"), thinking: thinkingOf(show, modelId, declared) };
}

export function providerModelFromShow(
  providerId: string,
  modelId: string,
  show: Wire,
  options: { readonly contextTokens?: number } = {},
): AiProviderModel | null {
  const contextTokens = options.contextTokens ?? DEFAULT_CONTEXT_TOKENS;
  const declared = new Set(Array.isArray(show["capabilities"]) ? (show["capabilities"] as string[]) : []);
  const info = record(show["model_info"]);
  const maximum = infoValue(info, "context_length");
  const context = maximum !== null ? Math.min(maximum, contextTokens) : contextTokens;
  let settings: Wire;
  if (declared.has("completion")) {
    const modalities = new Set<AiFileMedium>([AiFileMedium.Text]);
    if (declared.has("vision")) {
      modalities.add(AiFileMedium.Image);
    }
    const thinking = thinkingOf(show, modelId, declared);
    const efforts = thinking === "none" ? [] : thinking === "boolean" ? THINKING_EFFORTS : new Set(NAMED_LEVELS);
    const reasoning = reasoningFromEfforts(efforts);
    settings = {
      input: {
        modalities,
        maxTokens: context,
        parameters: textParameterSet({ tools: declared.has("tools"), sampling: true, structured: true }, reasoning),
        reasoning,
      },
      output: { modalities: new Set([AiOutputModality.Text]), streaming: true },
    };
  } else if (declared.has("embedding")) {
    const native = infoValue(info, "embedding_length");
    if (native === null) {
      return null;
    }
    const dimensions = new Set<number>([...DIMENSION_STEPS.filter((d) => d <= native), native]);
    settings = {
      input: { modalities: new Set([AiFileMedium.Text]), maxTokens: context, inputsPerCall: EMBEDDING_BATCH },
      output: { modalities: new Set([AiOutputModality.Embeddings]), dimensions },
    };
  } else {
    return null;
  }
  return AiProviderModelSchema.parse({ providerId, id: modelId, settings });
}

function infoValue(info: Wire, suffix: string): number | null {
  for (const [key, value] of Object.entries(info)) {
    if (key.endsWith(`.${suffix}`) && !key.includes(".vision.") && typeof value === "number" && Number.isInteger(value)) {
      return value;
    }
  }
  return null;
}


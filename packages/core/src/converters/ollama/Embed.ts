/**
 * `/api/embed`: an OpenRouter `EmbeddingsRequest` to Ollama's body and its answer back. Ollama's `truncate` defaults to
 * true, which cuts each input to the window: an over-long input is an error here, never a vector of its first part.
 * Token arrays, chunk lists and multimodal items are refused; `input_type` is dropped and reported.
 */

import type { EmbeddingsRequest, EmbeddingsResult } from "@agent-harness/openrouter";
import { AiErrorCode } from "../../ErrorCodes";
import { ChatErrorType, chatError, emptyReport, fail, ok } from "../Converter";
import type { ChatError, ConversionRefusal, ConversionReport, ResponseContext, Result } from "../Converter";
import { ollamaUsage, ollamaMissingUsage } from "./Response";
import type { OllamaWire } from "./OllamaWire";

const INPUT = "input";
const FLOAT_BYTES = 4;

/** Ollama's /api/embed takes a list and returns one vector per item; the server declares no ceiling. */
export const EMBEDDING_BATCH = 64;

export function toOllamaEmbedRequest(
  req: EmbeddingsRequest,
  model: string,
  options: { readonly contextTokens?: number; readonly requireParameters?: boolean } = {},
): Result<{ readonly body: OllamaWire; readonly report: ConversionReport }, ConversionRefusal> {
  const input = typeof req.input === "string" ? [req.input] : req.input;
  if (!Array.isArray(input) || !input.every((item) => typeof item === "string")) {
    return fail({ field: INPUT, message: "Ollama embeds text: token arrays, chunk lists and multimodal items are refused" });
  }
  const report = emptyReport();
  if (req.input_type !== undefined) {
    if (options.requireParameters === true) {
      return fail({ field: "input_type", message: "unsupported and provider.require_parameters is true" });
    }
    report.dropped.push({ field: "input_type", reason: "Ollama has no input type" });
  }
  const body: OllamaWire = { model, input, truncate: false };
  if (options.contextTokens !== undefined) {
    body["options"] = { num_ctx: options.contextTokens };
  }
  if (req.dimensions !== undefined) {
    body["dimensions"] = req.dimensions;
  }
  return ok({ body, report });
}

function base64Of(vector: readonly number[]): string {
  const bytes = new Uint8Array(vector.length * FLOAT_BYTES);
  const view = new DataView(bytes.buffer);
  for (const [i, value] of vector.entries()) {
    view.setFloat32(i * FLOAT_BYTES, value, true);
  }
  return Buffer.from(bytes).toString("base64");
}

/** The answer as an `EmbeddingsResult`; `expected` is the number of inputs sent, and the vectors must match it. */
export function fromOllamaEmbedResponse(
  res: OllamaWire,
  ctx: ResponseContext,
  options: { readonly expected: number; readonly encoding?: "float" | "base64" },
): Result<EmbeddingsResult, ChatError> {
  const vectors = Array.isArray(res["embeddings"]) ? (res["embeddings"] as number[][]) : [];
  if (vectors.length !== options.expected) {
    return fail(
      chatError({
        status: 502,
        message: `sent ${options.expected} inputs, got ${vectors.length} vectors back`,
        error_type: ChatErrorType.Server,
        provider_code: AiErrorCode.EmbeddingCount,
        retryable: true,
      }),
    );
  }
  const usage = ollamaUsage(res, { embedding: true });
  if (usage === null) {
    return fail(ollamaMissingUsage());
  }
  return ok({
    object: "list",
    model: ctx.model.id,
    data: vectors.map((vector, index) => ({
      object: "embedding",
      index,
      embedding: options.encoding === "base64" ? base64Of(vector.map(Number)) : vector.map(Number),
    })),
    usage: { prompt_tokens: usage.prompt_tokens, total_tokens: usage.total_tokens },
  } as EmbeddingsResult);
}

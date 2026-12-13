/**
 * The Bedrock embedding maps: one `InvokeModel` body and answer per model family.
 *
 * Converse has no embeddings, and Bedrock has no common embeddings API: every family takes its own JSON. What is the
 * same everywhere is our side of it: one user message whose parts are the inputs, one `embedding` part per input back,
 * in order, usage in input tokens. The binding makes Bedrock look like that by chunking a batch to what a family takes
 * per call (Titan takes one input, Cohere up to 96) and summing the usage, which Bedrock reports in the
 * `x-amzn-bedrock-input-token-count` response header for every family (Cohere's body carries no count at all).
 *
 * Families are recognised from the model id, with any cross-region prefix (`eu.`, `global.`, ...) stripped, so
 * `eu.cohere.embed-v4:0` and `cohere.embed-v4:0` are the same family.
 */

import { repr } from "../../Base";
import type { AiCallError } from "../../Errors";
import { AiEmbeddingPurpose } from "../../generation/Settings";
import type { AiResolvedEmbeddingSettings } from "../../generation/Settings";
import { AiFileMedium } from "../../Media";
import { aiFileMedium } from "../../Messages";
import type { AiContent, AiFile } from "../../Messages";
import { bareModelId } from "./Claude";
import { requestError, transportError } from "../Errors";
import { AiErrorCode } from "../../ErrorCodes";

export const USAGE_HEADER = "x-amzn-bedrock-input-token-count";

// Ours to Cohere's `input_type`, one to one. Cohere requires one; a call that says nothing embeds as a document, the
// side of retrieval that is stored.
const COHERE_INPUT_TYPES: Readonly<Record<AiEmbeddingPurpose, string>> = {
  document: "search_document",
  query: "search_query",
  classification: "classification",
  clustering: "clustering",
};

/** A text, or an image file with bytes. */
export type Input = string | AiFile;

export type Body = Record<string, unknown>;
export type BuildBody = (inputs: readonly Input[], settings: AiResolvedEmbeddingSettings) => Body | AiCallError;
export type ReadVectors = (body: Body) => number[][] | AiCallError;

/** How one family is called: how many inputs per call, which media, and its two maps. */
export type EmbedFamily = {
  readonly name: string;
  readonly perCall: number;
  readonly modalities: ReadonlySet<AiFileMedium>;
  readonly body: BuildBody;
  readonly vectors: ReadVectors;
};

function b64(file: AiFile): string {
  if (file.source.kind !== "bytes") {
    throw new Error("inputsOf lets only byte-backed images through");
  }
  return Buffer.from(file.source.data).toString("base64");
}

// ── Titan text v2: one text per call, a normalize switch, 256 · 512 · 1024 ────

function titanTextBody(inputs: readonly Input[], settings: AiResolvedEmbeddingSettings): Body | AiCallError {
  if (settings.purpose !== undefined) {
    return requestError(AiErrorCode.UnsupportedSetting, "Titan text embeddings take no purpose");
  }
  const body: Body = { inputText: inputs[0] };
  if (settings.dimensions !== undefined) {
    body["dimensions"] = settings.dimensions;
  }
  if (settings.normalize !== undefined) {
    body["normalize"] = settings.normalize;
  }
  return body;
}

// ── Titan multimodal v1: one text or one image per call, 256 · 384 · 1024 ─────

function titanImageBody(inputs: readonly Input[], settings: AiResolvedEmbeddingSettings): Body | AiCallError {
  if (settings.purpose !== undefined) {
    return requestError(AiErrorCode.UnsupportedSetting, "Titan multimodal embeddings take no purpose");
  }
  if (settings.normalize === false) {
    return requestError(AiErrorCode.UnsupportedSetting, "Titan multimodal embeddings take no normalize switch");
  }
  const item = inputs[0] as Input;
  const body: Body = typeof item === "string" ? { inputText: item } : { inputImage: b64(item) };
  if (settings.dimensions !== undefined) {
    body["embeddingConfig"] = { outputEmbeddingLength: settings.dimensions };
  }
  return body;
}

function titanVectors(body: Body): number[][] | AiCallError {
  const vector = body["embedding"];
  if (!Array.isArray(vector) || vector.length === 0) {
    return transportError(AiErrorCode.MalformedResponse, `a Titan answer without an embedding: ${repr(Object.keys(body).sort())}`);
  }
  return [vector as number[]];
}

// ── Cohere v3 and v4: a list of texts per call, a purpose, v4 picks its size ──

function cohereBody(sizes: boolean): BuildBody {
  return (inputs, settings) => {
    if (settings.normalize === false) {
      return requestError(AiErrorCode.UnsupportedSetting, "Cohere embeddings are always normalised; normalize=False");
    }
    if (settings.dimensions !== undefined && !sizes && settings.dimensions !== 1024) {
      return requestError(AiErrorCode.UnsupportedSetting,
        `Cohere v3 embeds at 1024 only; dimensions=${settings.dimensions}`,
      );
    }
    const body: Body = {
      texts: [...inputs],
      input_type: COHERE_INPUT_TYPES[settings.purpose ?? AiEmbeddingPurpose.Document],
      embedding_types: ["float"],
      // An input over the window is an error, never silently cut.
      truncate: "NONE",
    };
    if (sizes && settings.dimensions !== undefined) {
      body["output_dimension"] = settings.dimensions;
    }
    return body;
  };
}

function cohereVectors(body: Body): number[][] | AiCallError {
  const embeddings = body["embeddings"];
  const vectors =
    typeof embeddings === "object" && embeddings !== null && !Array.isArray(embeddings)
      ? (embeddings as Record<string, unknown>)["float"]
      : embeddings;
  if (!Array.isArray(vectors) || vectors.length === 0) {
    return transportError(AiErrorCode.MalformedResponse,
      `a Cohere answer without float embeddings: ${repr(Object.keys(body).sort())}`,
    );
  }
  return vectors as number[][];
}

const TEXT: ReadonlySet<AiFileMedium> = new Set([AiFileMedium.Text]);

export const FAMILIES: Readonly<Record<string, EmbedFamily>> = {
  "amazon.titan-embed-text-v2": {
    name: "titan-text-v2",
    perCall: 1,
    modalities: TEXT,
    body: titanTextBody,
    vectors: titanVectors,
  },
  "amazon.titan-embed-image-v1": {
    name: "titan-multimodal-v1",
    perCall: 1,
    modalities: new Set([AiFileMedium.Text, AiFileMedium.Image]),
    body: titanImageBody,
    vectors: titanVectors,
  },
  "cohere.embed-english-v3": {
    name: "cohere-v3",
    perCall: 96,
    modalities: TEXT,
    body: cohereBody(false),
    vectors: cohereVectors,
  },
  "cohere.embed-multilingual-v3": {
    name: "cohere-v3",
    perCall: 96,
    modalities: TEXT,
    body: cohereBody(false),
    vectors: cohereVectors,
  },
  "cohere.embed-v4": { name: "cohere-v4", perCall: 96, modalities: TEXT, body: cohereBody(true), vectors: cohereVectors },
};

/** The family `modelId` belongs to, ARN, cross-region prefix and version suffix aside. */
export function familyOf(modelId: string): EmbedFamily | AiCallError {
  const bare = bareModelId(modelId);
  for (const [prefix, family] of Object.entries(FAMILIES)) {
    if (bare.startsWith(prefix)) {
      return family;
    }
  }
  return requestError(AiErrorCode.UnsupportedModel,
    `${repr(modelId)} is no Bedrock embedding family this binding knows: ${repr(Object.keys(FAMILIES).sort())}`,
  );
}

/** The embedding inputs, in order: text parts and text files as strings, images as files. */
export function inputsOf(parts: readonly AiContent[], family: EmbedFamily): Input[] | AiCallError {
  const inputs: Input[] = [];
  for (const part of parts) {
    if (part.kind === "text") {
      inputs.push(part.text);
    } else if (part.kind === "file" && family.modalities.has(aiFileMedium(part)) && part.source.kind === "bytes") {
      if (aiFileMedium(part) === AiFileMedium.Text) {
        inputs.push(new TextDecoder("utf-8").decode(part.source.data));
      } else {
        inputs.push(part);
      }
    } else {
      const what = part.kind === "file" ? aiFileMedium(part) : part.kind;
      return requestError(AiErrorCode.UnsupportedContent, `${family.name} embeds no ${what} input`);
    }
  }
  return inputs;
}

export function chunks(inputs: readonly Input[], size: number): Input[][] {
  const out: Input[][] = [];
  for (let i = 0; i < inputs.length; i += size) {
    out.push(inputs.slice(i, i + size));
  }
  return out;
}

/** Usage for one call: the header every family sends, else Titan's own count in the body. */
export function inputTokens(headers: Readonly<Record<string, string>>, body: Body): number | AiCallError {
  const count = headers[USAGE_HEADER];
  if (count !== undefined) {
    return Number.parseInt(count, 10);
  }
  const own = body["inputTextTokenCount"];
  if (typeof own === "number" && Number.isInteger(own)) {
    return own;
  }
  return transportError(AiErrorCode.MissingUsage, "Bedrock returned no input token count; usage is never guessed");
}


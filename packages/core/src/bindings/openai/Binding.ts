/**
 * `OpenAiBinding`: Chat Completions over HTTP, for OpenAI and every server that copies its shape (vLLM, LM Studio, llama.cpp,
 * a gateway). Built from a provider's `connection`: `{"base_url": "https://api.openai.com/v1", "read_timeout": 300,
 * "attempts": 3, "max_tokens_field": "max_completion_tokens", "headers": {}}`; the key is the row's `credentialRef`, sent as a
 * bearer token. A local server needs no key. `GET {base_url}/models` lists the ids (discovery for `model_source: discovered`).
 *
 * Beside chat it serves two OpenRouter-shaped kinds that OpenAI defines the same way: speech (`POST {base_url}/audio/speech`) and
 * transcription (`POST {base_url}/audio/transcriptions`, always multipart). Only the fields OpenAI defines are sent; a field it
 * does not define is dropped, or refused naming the field when the route says `requireParameters`.
 */

import { zSTTResponse } from "@agent-harness/openrouter";
import type { SpeechRequest, STTResponse } from "@agent-harness/openrouter";

import { kindPath } from "../../ai/Kinds";
import type { AiCallError } from "../../Errors";
import { AiErrorCode } from "../../ErrorCodes";
import type { ChatRoute } from "../../Execution";
import { isTranscribeUpload } from "../../MediaKinds";
import type { MediaBytes, TranscribeRequest } from "../../MediaKinds";

import { createSseDecoder, parseEventData } from "../../converters/Sse";
import { createOpenAiConverter } from "../../converters/openai";
import { OpenAiFlavour } from "../../converters/openai/OpenAiWire";
import type { OpenAiWire } from "../../converters/openai/OpenAiWire";
import type { IAiModelDiscovery, AiProvider, AiProviderModel } from "../../models/Catalogue";
import { HttpChatBinding } from "../http/HttpBinding";
import type { HttpBindingOptions, HttpProtocolSpec, KindSchema } from "../http/HttpBinding";
import { requestError } from "../Errors";
import { asList, httpOptionsOf, listedModel } from "../http/Deps";
import type { BindingDeps } from "../http/Deps";

export const OPENAI_BASE_URL = "https://api.openai.com/v1";
const DONE = "[DONE]";
const SPEECH_PATH = kindPath("speech");
const TRANSCRIPTIONS_PATH = kindPath("transcription");
/** The speech fields OpenAI defines; `stream_format: "audio"` is its default, so it needs no field. */
const SPEECH_FIELDS = ["model", "input", "voice", "response_format", "speed", "instructions"] as const;
/** The transcription form fields OpenAI defines (the `[]` ones keep their name). */
const TRANSCRIPTION_FIELDS = ["language", "prompt", "response_format", "temperature", "timestamp_granularities[]"] as const;
const TRANSCRIPTION_FORMATS = new Set(["json", "verbose_json"]);

/**
 * OpenAI answers `{text, usage?}` with a usage object of its own shape, so the answer is read for what OpenRouter's shape and
 * OpenAI's share: the whole object when it fits the schema, else the text alone. No text is a malformed answer.
 */
const transcriptionAnswer: KindSchema<STTResponse> = {
  safeParse(value) {
    const whole = zSTTResponse.safeParse(value);
    if (whole.success) {
      return { success: true, data: whole.data };
    }
    const text = typeof value === "object" && value !== null ? (value as { text?: unknown }).text : undefined;
    return typeof text === "string" ? { success: true, data: { text } } : { success: false, error: { message: "no `text` in the answer" } };
  },
};

/** The refusal for fields this server cannot take when the route requires every parameter, else `null` (they are dropped). */
function unmapped(fields: readonly string[], route: ChatRoute): AiCallError | null {
  const [first] = fields;
  return route.requireParameters && first !== undefined ? requestError(AiErrorCode.UnsupportedSetting, `${first}: not defined by this provider's API and the route requires every parameter`) : null;
}

/** A stream event that is not JSON is the error the translator reports (the OpenAI shape's own `error` event). */
const UNREADABLE: OpenAiWire = { error: { code: 502, message: "the stream carried an event that is not JSON" } };

/** SSE bytes to Chat Completions chunks; the `[DONE]` sentinel is the transport's and yields nothing. */
export function createOpenAiSseDecoder(): { push(chunk: string | Uint8Array): OpenAiWire[]; end(): OpenAiWire[] } {
  const sse = createSseDecoder();
  const read = (events: ReturnType<typeof sse.push>): OpenAiWire[] =>
    events
      .filter(({ data }) => data.trim() !== DONE)
      .map(({ data }) => {
        const parsed = parseEventData(data);
        return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as OpenAiWire) : UNREADABLE;
      });
  return { push: (chunk) => read(sse.push(chunk)), end: () => read(sse.end()) };
}

export function openAiSpec(options: {
  readonly name: string;
  readonly flavour: OpenAiFlavour;
  readonly keyRequired: boolean;
  readonly maxTokensField?: "max_tokens" | "max_completion_tokens";
}): HttpProtocolSpec<unknown, OpenAiWire, OpenAiWire> {
  return {
    name: options.name,
    converter: createOpenAiConverter({ flavour: options.flavour, ...(options.maxTokensField === undefined ? {} : { maxTokensField: options.maxTokensField }) }) as HttpProtocolSpec<unknown, OpenAiWire, OpenAiWire>["converter"],
    keyRequired: options.keyRequired,
    url: (base) => `${base}/chat/completions`,
    authHeaders: (key) => ({ authorization: `Bearer ${key}` }),
    decoder: createOpenAiSseDecoder,
  };
}

export class OpenAiBinding extends HttpChatBinding<unknown, OpenAiWire, OpenAiWire> implements IAiModelDiscovery {
  constructor(options: HttpBindingOptions & { readonly maxTokensField?: "max_tokens" | "max_completion_tokens" }) {
    super(openAiSpec({ name: "OpenAI", flavour: OpenAiFlavour.OpenAi, keyRequired: false, ...(options.maxTokensField === undefined ? {} : { maxTokensField: options.maxTokensField }) }), options);
  }

  static fromProvider(provider: AiProvider, deps: BindingDeps = {}): OpenAiBinding {
    const field = provider.connection["max_tokens_field"];
    return new OpenAiBinding({
      ...httpOptionsOf(provider, OPENAI_BASE_URL, deps),
      ...(field === "max_tokens" || field === "max_completion_tokens" ? { maxTokensField: field } : {}),
    });
  }

  /** Spoken audio: `POST {base_url}/audio/speech`, with the fields OpenAI defines; the answer is the audio. */
  async speech(request: SpeechRequest, route: ChatRoute, signal?: AbortSignal): Promise<MediaBytes | AiCallError> {
    if (request.voice === undefined) {
      return requestError(AiErrorCode.UnsupportedSetting, "voice: this provider's API requires a voice");
    }
    const extras = Object.keys(request).filter((name) => !(SPEECH_FIELDS as readonly string[]).includes(name) && !(name === "stream_format" && request.stream_format === "audio"));
    const refused = unmapped(extras, route);
    if (refused !== null) {
      return refused;
    }
    const body = Object.fromEntries(SPEECH_FIELDS.filter((name) => request[name] !== undefined).map((name) => [name, request[name]]));
    return this.postBinary(`${this.baseUrl}${SPEECH_PATH}`, body, route.provider.id, signal);
  }

  /** The text of an audio file: `POST {base_url}/audio/transcriptions` as multipart; a JSON request's inline audio becomes the file. */
  async transcribe(request: TranscribeRequest, route: ChatRoute, signal?: AbortSignal): Promise<STTResponse | AiCallError> {
    const form = new FormData();
    let fields: Record<string, string>;
    if (isTranscribeUpload(request)) {
      form.set("file", new Blob([new Uint8Array(request.file.bytes)], { type: request.file.contentType }), request.file.filename);
      fields = { ...request.fields };
    } else {
      const audio = request.input_audio;
      if (!("data" in audio)) {
        return requestError(AiErrorCode.UnsupportedSetting, "input_audio.url: this provider's API takes the audio as a file, not a url");
      }
      form.set("file", new Blob([Buffer.from(audio.data, "base64")]), `audio.${audio.format}`);
      const { model: _model, input_audio: _audio, ...rest } = request;
      fields = Object.fromEntries(
        Object.entries(rest)
          .filter(([, value]) => value !== undefined)
          .map(([name, value]) => [Array.isArray(value) ? `${name}[]` : name, Array.isArray(value) ? value.join(",") : String(value)]),
      );
    }
    const format = fields["response_format"];
    if (format !== undefined && !TRANSCRIPTION_FORMATS.has(format)) {
      return requestError(AiErrorCode.UnsupportedSetting, `response_format: ${format} is not served, only json and verbose_json`);
    }
    const dropped = Object.keys(fields).filter((name) => name !== "model" && !(TRANSCRIPTION_FIELDS as readonly string[]).includes(name));
    const refused = unmapped(dropped, route);
    if (refused !== null) {
      return refused;
    }
    form.set("model", request.model);
    for (const name of TRANSCRIPTION_FIELDS) {
      const value = fields[name];
      if (value === undefined) {
        continue;
      }
      if (name === "timestamp_granularities[]") {
        for (const part of value.split(",")) {
          form.append(name, part);
        }
      } else {
        form.set(name, value);
      }
    }
    return this.postMultipart(`${this.baseUrl}${TRANSCRIPTIONS_PATH}`, form, transcriptionAnswer, route.provider.id, signal);
  }

  /** The ids the server lists; the card or the provider's `model_defaults` say the rest. */
  async discover(provider: AiProvider): Promise<AiProviderModel[]> {
    const body = await this.getJson(`${this.baseUrl}/models`);
    return asList(body["data"])
      .filter((row) => typeof row["id"] === "string")
      .map((row) => listedModel(provider, row["id"] as string, undefined, undefined));
  }
}


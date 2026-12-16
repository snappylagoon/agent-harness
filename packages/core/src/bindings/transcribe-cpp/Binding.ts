/**
 * `TranscribeCppBinding`: speech-to-text on this machine, through the `LocalTranscriber` port the host provides (the engine
 * is the host's, not core's). It serves the transcription kind only: chat is refused. The audio must be PCM16 mono 16 kHz WAV
 * (`decodeWav`); a multipart upload or a JSON request with inline base64 audio is read. A local call costs nothing, so the
 * answer says `cost: 0`. Browser-safe: no `node:`, no `Buffer`.
 */

import type { STTResponse } from "@agent-harness/openrouter";

import type { AiCallError } from "../../Errors";
import { AiErrorCode } from "../../ErrorCodes";
import { BINDING_SHAPE_CHAT } from "../../Execution";
import type { ChatRoute, ChatStreamItem, IAiBinding } from "../../Execution";
import type { LocalTranscriber } from "../../LocalTranscriber";
import { isTranscribeUpload } from "../../MediaKinds";
import type { TranscribeRequest } from "../../MediaKinds";
import { wireId } from "../../models/Cards";
import type { AiProvider } from "../../models/Catalogue";
import { UnsupportedAudioFormatError, base64ToBytes, decodeWav } from "../../Wav";
import { requestError } from "../Errors";
import type { BindingDeps } from "../http/Deps";

const TRANSCRIPTION_FORMATS = new Set(["json", "verbose_json"]);
const CHAT_REFUSAL = "this provider serves transcription only, not chat";

/** The port, or a function that finds it when a call needs it (a host may provide the port after the binding is built). */
export type LocalTranscriberSource = LocalTranscriber | (() => LocalTranscriber | undefined) | undefined;

function resolvePort(source: LocalTranscriberSource): LocalTranscriber | undefined {
  return typeof source === "function" ? source() : source;
}

export class TranscribeCppBinding implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;

  constructor(private readonly source: LocalTranscriberSource) {}

  static fromProvider(_provider: AiProvider, deps: BindingDeps = {}): TranscribeCppBinding {
    return new TranscribeCppBinding(deps.localTranscriber);
  }

  async generate(): Promise<AiCallError> {
    return requestError(AiErrorCode.UnsupportedKind, CHAT_REFUSAL);
  }

  // eslint-disable-next-line require-yield
  async *stream(): AsyncGenerator<ChatStreamItem> {
    yield requestError(AiErrorCode.UnsupportedKind, CHAT_REFUSAL);
  }

  async transcribe(request: TranscribeRequest, route: ChatRoute, signal?: AbortSignal): Promise<STTResponse | AiCallError> {
    const port = resolvePort(this.source);
    if (port === undefined) {
      return requestError(AiErrorCode.SpeechNotAvailable, "no local transcriber is available in this host");
    }
    const model = wireId(route.resolved);
    const availability = port.availability(model);
    if (!availability.available) {
      return requestError(AiErrorCode.SpeechNotAvailable, availability.reason);
    }
    let bytes: Uint8Array;
    let fields: Readonly<Record<string, string>>;
    if (isTranscribeUpload(request)) {
      bytes = request.file.bytes;
      fields = request.fields;
    } else {
      const audio = request.input_audio;
      if (!("data" in audio)) {
        return requestError(AiErrorCode.UnsupportedSetting, "input_audio.url: local transcription takes the audio as a file, not a url");
      }
      bytes = base64ToBytes(audio.data);
      fields = request.language === undefined ? {} : { language: request.language };
    }
    const format = fields["response_format"];
    if (format !== undefined && !TRANSCRIPTION_FORMATS.has(format)) {
      return requestError(AiErrorCode.UnsupportedSetting, `response_format: ${format} is not served, only json and verbose_json`);
    }
    let pcm: Float32Array;
    try {
      pcm = decodeWav(bytes);
    } catch (failure) {
      if (failure instanceof UnsupportedAudioFormatError) {
        return requestError(failure.code, failure.message);
      }
      throw failure;
    }
    if (signal?.aborted) {
      return requestError(AiErrorCode.Canceled, "the transcription was canceled");
    }
    try {
      const text = await port.transcribe(pcm, fields["language"] ?? null, signal, { model, prompt: fields["prompt"] });
      return { text, usage: { input_tokens: 0, output_tokens: 0, cost: 0 } };
    } catch (failure) {
      if (signal?.aborted || (failure instanceof Error && failure.name === "AbortError")) {
        return requestError(AiErrorCode.Canceled, "the transcription was canceled");
      }
      return requestError(AiErrorCode.SpeechEngineFailed, failure instanceof Error ? failure.message : String(failure));
    }
  }
}

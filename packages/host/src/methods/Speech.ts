import { resolve } from "node:path";

import { AiErrorCode, isAiCallError } from "@agent-harness/core";
import type { AiCaller, LocalTranscriber } from "@agent-harness/core";

import { ConsentStore } from "../speech/Consent";
import { DEFAULT_DICTATION_MODEL, SpeechDestination, isLocalAddress, speechDestination } from "../speech/Destination";
import { SpeechError } from "../speech/Engine";
import { ModelManager } from "../speech/ModelManager";
import type { ModelStatus } from "../speech/ModelManager";
import { SpeechService } from "../speech/SpeechService";
import type { SpeechServiceOptions, SpeechStreamItem } from "../speech/SpeechService";

/**
 * The host's methods of dictation (docs/DICTATION.md, `speech.*`). No gate beyond the scopes `speech:read` and `speech:write`, which the
 * transport checks before the call gets here: the person dictates into their own composer. `speech.status` always works, with no engine
 * too (it says why not). The audio of a phrase goes through `AiClient.transcribe` to the model at the session's address.
 */

/** The host's `speech` option. All parts are optional. */
export type SpeechOptions = {
  /** The model manager of the local model (`createLocalSpeech(...).models`). Default: one on `dataDir`, nothing fetched until a download is asked. */
  readonly models?: ModelManager;
  /** The data folder; the consent list is `<dataDir>/speech/consent.json`. Without it consent is kept in memory. */
  readonly dataDir?: string;
  /** Service timings (tests shorten them). */
  readonly vad?: SpeechServiceOptions["vad"];
  readonly backlog?: number;
};

export type CallerInput = { readonly caller: AiCaller };

/** What the host gives the state: the engine port and the call to the transcription model. */
export type SpeechDeps = {
  readonly transcriber: LocalTranscriber | undefined;
  readonly transcribe: SpeechServiceOptions["transcribe"];
};

const ENGINE_NAME = "transcribe-cpp";
const NO_ENGINE = "none";
const NO_ENGINE_REASON = "this host has no local speech engine";

export type SpeechStatusView = {
  readonly availability: { readonly available: boolean; readonly reason: string | null; readonly platform: string; readonly arch: string };
  readonly engine: string;
  readonly model: { readonly id: string; readonly name: string; readonly sizeBytes: number; readonly sha256: string; readonly revision: string; readonly licence: string; readonly sourceUrl: string };
  readonly modelState: ModelStatus;
  /** Where the audio of dictation goes for the asked address. */
  readonly destination: { readonly state: SpeechDestination; readonly model: string };
};

/** The model manager, consent store and session service of one host; made at the first speech call. */
export class SpeechState {
  readonly models: ModelManager;
  readonly consent: ConsentStore;
  readonly service: SpeechService;
  private readonly transcriber: LocalTranscriber | undefined;

  constructor(options: SpeechOptions, deps: SpeechDeps) {
    this.transcriber = deps.transcriber;
    this.models = options.models ?? new ModelManager({ dataDir: resolve(options.dataDir ?? "data") });
    this.consent = new ConsentStore(options.dataDir === undefined ? undefined : resolve(options.dataDir));
    this.service = new SpeechService({ transcribe: deps.transcribe, ...(options.vad === undefined ? {} : { vad: options.vad }), ...(options.backlog === undefined ? {} : { backlog: options.backlog }) });
  }

  destination(address: string): SpeechDestination {
    return speechDestination({ local: isLocalAddress(address), consented: this.consent.has(address) });
  }

  status(address: string): SpeechStatusView {
    const availability = this.transcriber?.availability() ?? { available: false as const, reason: NO_ENGINE_REASON };
    const model = this.models.model;
    return {
      availability: { available: availability.available, reason: availability.available ? null : availability.reason, platform: process.platform, arch: process.arch },
      engine: this.transcriber === undefined ? NO_ENGINE : ENGINE_NAME,
      model: { id: model.id, name: model.name, sizeBytes: model.sizeBytes, sha256: model.sha256, revision: model.revision, licence: model.licence, sourceUrl: model.sourceUrl },
      modelState: this.models.status(),
      destination: { state: this.destination(address), model: address },
    };
  }

  /** The refusal when the local engine cannot run: no engine or platform, or the model is not downloaded. */
  requireLocalReady(): void {
    const availability = this.transcriber?.availability() ?? { available: false as const, reason: NO_ENGINE_REASON };
    if (availability.available) {
      return;
    }
    if (this.transcriber !== undefined && this.models.modelPath() === null) {
      throw new SpeechError(AiErrorCode.SpeechModelMissing, "the speech model is not downloaded");
    }
    throw new SpeechError(AiErrorCode.SpeechNotAvailable, availability.reason);
  }

  /** The refusal when the device has no engine (for the model download). */
  requireEngine(): void {
    const availability = this.transcriber?.availability();
    // a missing model is what a download fixes: only an engine that cannot run here refuses it
    if (availability === undefined || (!availability.available && this.models.modelPath() !== null)) {
      throw new SpeechError(AiErrorCode.SpeechNotAvailable, availability === undefined || availability.available ? NO_ENGINE_REASON : availability.reason);
    }
  }
}

/** `AiClient.transcribeWire` as the service's `transcribe`: the text, or a `SpeechError` whose code is a speech or audio code (else `speech_engine_failed`). */
export async function transcribeWith(
  call: (request: unknown, signal?: AbortSignal) => Promise<unknown>,
  wav: Uint8Array,
  language: string | null,
  model: string,
  signal?: AbortSignal,
): Promise<string> {
  const answer = await call({ kind: "multipart", model, file: { bytes: wav, contentType: "audio/wav", filename: "dictation.wav" }, fields: language === null ? {} : { language } }, signal);
  if (isAiCallError(answer)) {
    const code = String(answer.code);
    const known = code.startsWith("speech_") || code === AiErrorCode.UnsupportedAudioFormat;
    throw new SpeechError(known ? (code as AiErrorCode) : AiErrorCode.SpeechEngineFailed, answer.message);
  }
  return (answer as { result: { text: string } }).result.text;
}

export function hostSpeechStatus(state: SpeechState, input: CallerInput & { readonly model?: string | undefined }): SpeechStatusView {
  return state.status(input.model ?? DEFAULT_DICTATION_MODEL);
}

export function hostSpeechDownload(state: SpeechState, input: CallerInput & { readonly consent: boolean; readonly modelId?: string | undefined }): ModelStatus {
  if (!input.consent) {
    throw new SpeechError(AiErrorCode.SpeechConsentRequired, "downloading the speech model needs the person's consent");
  }
  if (input.modelId !== undefined && input.modelId !== state.models.model.id) {
    throw new SpeechError(AiErrorCode.InvalidInput, `no speech model ${input.modelId}`);
  }
  state.requireEngine();
  return state.models.download(true);
}

export function hostSpeechDownloadCancel(state: SpeechState, _input: CallerInput): ModelStatus {
  state.requireEngine();
  return state.models.cancel();
}

export function hostSpeechStart(
  state: SpeechState,
  input: CallerInput & { readonly language?: string | undefined; readonly run?: number | undefined; readonly model?: string | undefined },
): { readonly sessionId: string; readonly run: number } {
  const model = input.model ?? DEFAULT_DICTATION_MODEL;
  const destination = state.destination(model);
  if (destination === SpeechDestination.RemoteNeedsConsent) {
    throw new SpeechError(AiErrorCode.SpeechConsentRequired, `sending audio to ${model} needs the person's consent`, { model });
  }
  if (destination === SpeechDestination.Local) {
    state.requireLocalReady();
  }
  return state.service.start({ language: input.language, run: input.run ?? 0, model });
}

export function hostSpeechAudio(state: SpeechState, input: CallerInput & { readonly sessionId: string; readonly run: number; readonly seq: number; readonly pcmB64: string }): { readonly acceptedSeq: number } {
  return state.service.audio(input);
}

export function hostSpeechStop(state: SpeechState, input: CallerInput & { readonly sessionId: string; readonly run: number; readonly cancel?: boolean | undefined }): Promise<{ readonly stopped: boolean }> {
  return state.service.stop(input);
}

export function hostSpeechFollow(state: SpeechState, input: CallerInput & { readonly sessionId: string; readonly after?: number | undefined; readonly signal?: AbortSignal | undefined }): AsyncGenerator<SpeechStreamItem, void, undefined> {
  return state.service.follow(input);
}

/** `speech.consent`: store or withdraw the person's consent to send audio to the address. A local address needs none: answers `granted: true`, stores nothing. */
export function hostSpeechConsent(state: SpeechState, input: CallerInput & { readonly model: string; readonly granted: boolean }): { readonly model: string; readonly granted: boolean } {
  const model = input.model.trim();
  if (model === "") {
    throw new SpeechError(AiErrorCode.InvalidInput, "speech.consent needs the address of a model");
  }
  if (isLocalAddress(model)) {
    return { model, granted: true };
  }
  if (input.granted) {
    state.consent.grant(model);
  } else {
    state.consent.revoke(model);
  }
  return { model, granted: input.granted };
}

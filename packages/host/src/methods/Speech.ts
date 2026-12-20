import { appendFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { AiErrorCode, SPEECH_MAX_KEEP_LOADED_S, SpeechModelState, SPEECH_MAX_VOCABULARY, SPEECH_MAX_VOCABULARY_TERM, isAiCallError } from "@agent-harness/core";
import type { AiCaller, LocalTranscriber, SpeechBackend, SpeechEarly, SpeechQuality, SpeechVad } from "@agent-harness/core";

import { ConsentStore } from "../speech/Consent";
import type { ModelEntry } from "../speech/Catalogue";
import { DEFAULT_DICTATION_MODEL, SpeechDestination, isLocalAddress, localModelId, speechDestination } from "../speech/Destination";
import type { EngineControl } from "../speech/DriverTranscriber";
import { SpeechError } from "../speech/Engine";
import { ModelLibrary } from "../speech/ModelLibrary";
import type { ModelStatus } from "../speech/ModelManager";
import { SpeechService } from "../speech/SpeechService";
import type { SpeechServiceOptions, SpeechStreamItem } from "../speech/SpeechService";
import type { VocabularyEntry } from "../speech/TextCleanup";


export type SpeechOptions = {
  readonly models?: ModelLibrary;
  readonly engine?: EngineControl;
  readonly dataDir?: string;
  readonly vad?: SpeechServiceOptions["vad"];
  readonly onUtterance?: SpeechServiceOptions["onUtterance"];
  readonly backlog?: number;
};

export { SpeechError };
export type { ModelStatus, SpeechStreamItem };

export type CallerInput = { readonly caller: AiCaller };

export type SpeechPort = {
  readonly transcriber: LocalTranscriber | undefined;
  readonly transcribe: SpeechServiceOptions["transcribe"];
};

const ENGINE_NAME = "transcribe-cpp";
const NO_ENGINE = "none";
const NO_ENGINE_REASON = "this host has no local speech engine";

export type SpeechModelView = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly quality: SpeechQuality;
  readonly recommended: boolean;
  readonly languages: readonly string[];
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly revision: string;
  readonly licence: string;
  readonly sourceUrl: string;
  readonly status: ModelStatus;
};

export type SpeechStatusView = {
  readonly availability: { readonly available: boolean; readonly reason: string | null; readonly platform: string; readonly arch: string };
  readonly engine: string;
  readonly model: Omit<SpeechModelView, "status">;
  readonly modelState: ModelStatus;
  readonly models: readonly SpeechModelView[];
  readonly backend: { readonly useGpu: boolean; readonly active: SpeechBackend | null; readonly gpuFallback: string | null };
  readonly destination: { readonly state: SpeechDestination; readonly model: string };
};

function speechLog(dataDir: string | undefined): (line: string) => void {
  return (line) => {
    console.warn(line);
    if (dataDir === undefined) {
      return;
    }
    try {
      const folder = join(resolve(dataDir), "speech");
      mkdirSync(folder, { recursive: true });
      appendFileSync(join(folder, "host.log"), `${new Date().toISOString()} ${line}\n`);
    } catch {
    }
  };
}

export class SpeechState {
  readonly models: ModelLibrary;
  readonly consent: ConsentStore;
  readonly service: SpeechService;
  private readonly transcriber: LocalTranscriber | undefined;
  private readonly control: EngineControl | undefined;

  constructor(options: SpeechOptions, deps: SpeechPort) {
    this.transcriber = deps.transcriber;
    this.control = options.engine;
    this.models = options.models ?? new ModelLibrary({ dataDir: resolve(options.dataDir ?? "data") });
    this.consent = new ConsentStore(options.dataDir === undefined ? undefined : resolve(options.dataDir));
    this.service = new SpeechService({ transcribe: deps.transcribe, log: speechLog(options.dataDir), ...(options.vad === undefined ? {} : { vad: options.vad }), ...(options.backlog === undefined ? {} : { backlog: options.backlog }), ...(options.onUtterance === undefined ? {} : { onUtterance: options.onUtterance }) });
  }

  destination(address: string): SpeechDestination {
    return speechDestination({ local: isLocalAddress(address), consented: this.consent.has(address) });
  }

  private view(entry: ModelEntry): SpeechModelView {
    const { id, name, description, quality, recommended, languages, sizeBytes, sha256, revision, licence, sourceUrl } = entry;
    return { id, name, description, quality, recommended, languages, sizeBytes, sha256, revision, licence, sourceUrl, status: this.models.get(id).status() };
  }

  private engineAvailability(modelId: string): { readonly available: true } | { readonly available: false; readonly reason: string } {
    return this.control?.engineAvailability() ?? this.transcriber?.availability(modelId) ?? { available: false, reason: NO_ENGINE_REASON };
  }

  status(address: string): SpeechStatusView {
    const availability = this.engineAvailability(this.modelIdOf(address));
    const models = this.models.list().map((manager) => this.view(manager.model));
    const asked = isLocalAddress(address) ? models.find((candidate) => candidate.id === localModelId(address)) : undefined;
    const { status, ...model } = asked ?? models.find((candidate) => candidate.id === localModelId(DEFAULT_DICTATION_MODEL)) ?? models[0]!;
    const backend = this.control?.backend() ?? { useGpu: false, active: null, gpuFallback: null };
    return {
      availability: { available: availability.available, reason: availability.available ? null : availability.reason, platform: process.platform, arch: process.arch },
      engine: this.transcriber === undefined ? NO_ENGINE : ENGINE_NAME,
      model,
      modelState: status,
      models,
      backend,
      destination: { state: this.destination(address), model: address },
    };
  }

  private modelIdOf(address: string): string {
    return isLocalAddress(address) ? localModelId(address) : localModelId(DEFAULT_DICTATION_MODEL);
  }

  requireLocalReady(modelId: string): void {
    this.models.get(modelId);
    const availability = this.transcriber?.availability(modelId) ?? { available: false as const, reason: NO_ENGINE_REASON };
    if (availability.available) {
      return;
    }
    if (this.transcriber !== undefined && this.models.modelPath(modelId) === null) {
      throw new SpeechError(AiErrorCode.SpeechModelMissing, "the speech model is not downloaded", { model_id: modelId });
    }
    throw new SpeechError(AiErrorCode.SpeechNotAvailable, availability.reason);
  }

  configureEngine(settings: Parameters<EngineControl["configure"]>[0]): void {
    this.control?.configure(settings);
  }

  warm(modelId: string): void {
    try {
      void this.transcriber?.warm?.(modelId).catch(() => undefined);
    } catch {
    }
  }

  async release(modelId: string): Promise<void> {
    await this.control?.release(modelId);
  }

  requireEngine(modelId: string): void {
    const availability = this.control?.engineAvailability() ?? this.transcriber?.availability(modelId);
    const modelPresent = this.control !== undefined || this.models.modelPath(modelId) !== null;
    if (availability === undefined || (!availability.available && modelPresent)) {
      throw new SpeechError(AiErrorCode.SpeechNotAvailable, availability === undefined || availability.available ? NO_ENGINE_REASON : availability.reason);
    }
  }
}

export async function transcribeWith(
  call: (request: unknown, signal?: AbortSignal) => Promise<unknown>,
  wav: Uint8Array,
  language: string | null,
  model: string,
  signal?: AbortSignal,
  hints: string | null = null,
): Promise<string> {
  const fields = { ...(language === null ? {} : { language }), ...(hints === null || !isLocalAddress(model) ? {} : { prompt: hints }) };
  const answer = await call({ kind: "multipart", model, file: { bytes: wav, contentType: "audio/wav", filename: "dictation.wav" }, fields }, signal);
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
  const modelId = input.modelId ?? localModelId(DEFAULT_DICTATION_MODEL);
  const manager = state.models.get(modelId);
  state.requireEngine(modelId);
  return manager.download(true);
}

export function hostSpeechDownloadCancel(state: SpeechState, input: CallerInput & { readonly modelId?: string | undefined }): ModelStatus {
  const modelId = input.modelId ?? localModelId(DEFAULT_DICTATION_MODEL);
  const manager = state.models.get(modelId);
  state.requireEngine(modelId);
  return manager.cancel();
}

export async function hostSpeechModelRemove(state: SpeechState, input: CallerInput & { readonly modelId: string }): Promise<ModelStatus> {
  const manager = state.models.get(input.modelId);
  if (manager.status().state === SpeechModelState.Downloading) {
    return manager.cancel();
  }
  await state.release(input.modelId);
  return manager.remove();
}

export type SpeechSessionOptions = {
  readonly removeFillers?: boolean | undefined;
  readonly vocabulary?: readonly VocabularyEntry[] | undefined;
  readonly vad?: SpeechVad | undefined;
  readonly early?: SpeechEarly | undefined;
  readonly useGpu?: boolean | undefined;
  readonly keepLoadedS?: number | undefined;
};

function checkSessionOptions(options: SpeechSessionOptions): void {
  const { vocabulary = [], keepLoadedS } = options;
  if (vocabulary.length > SPEECH_MAX_VOCABULARY || vocabulary.some((entry) => entry.term.trim() === "" || entry.term.length > SPEECH_MAX_VOCABULARY_TERM || (entry.heardAs ?? "").length > SPEECH_MAX_VOCABULARY_TERM)) {
    throw new SpeechError(AiErrorCode.InvalidInput, `vocabulary: at most ${SPEECH_MAX_VOCABULARY} entries, each term and heard_as 1 to ${SPEECH_MAX_VOCABULARY_TERM} characters`);
  }
  if (keepLoadedS !== undefined && (!Number.isInteger(keepLoadedS) || keepLoadedS < 0 || keepLoadedS > SPEECH_MAX_KEEP_LOADED_S)) {
    throw new SpeechError(AiErrorCode.InvalidInput, `keep_loaded_s: a whole number of seconds from 0 to ${SPEECH_MAX_KEEP_LOADED_S}`);
  }
}

export function hostSpeechStart(
  state: SpeechState,
  input: CallerInput & SpeechSessionOptions & { readonly language?: string | undefined; readonly run?: number | undefined; readonly model?: string | undefined },
): { readonly sessionId: string; readonly run: number } {
  const model = input.model ?? DEFAULT_DICTATION_MODEL;
  const destination = state.destination(model);
  if (destination === SpeechDestination.RemoteNeedsConsent) {
    throw new SpeechError(AiErrorCode.SpeechConsentRequired, `sending audio to ${model} needs the person's consent`, { model });
  }
  checkSessionOptions(input);
  if (destination === SpeechDestination.Local) {
    state.requireLocalReady(localModelId(model));
  }
  const started = state.service.start({ language: input.language, run: input.run ?? 0, model, removeFillers: input.removeFillers, vocabulary: input.vocabulary, vad: input.vad, early: input.early, local: destination === SpeechDestination.Local });
  if (destination === SpeechDestination.Local) {
    state.configureEngine({ useGpu: input.useGpu === true, keepLoadedS: input.keepLoadedS });
    state.warm(localModelId(model));
  }
  return started;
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

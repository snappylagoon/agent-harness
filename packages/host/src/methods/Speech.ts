import { resolve } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";

import { ChildEngineDriver } from "../speech/ChildEngine";
import { SpeechError } from "../speech/Engine";
import type { SpeechEngineDriver } from "../speech/Engine";
import { ModelManager } from "../speech/ModelManager";
import type { ModelStatus } from "../speech/ModelManager";
import { SpeechService } from "../speech/SpeechService";
import type { SpeechServiceOptions, SpeechStreamItem } from "../speech/SpeechService";

/**
 * The host's methods of dictation (docs/DICTATION.md, `speech.*`). No gate beyond the scopes `speech:read` and `speech:write`, which the
 * transport checks before the call gets here: the person dictates into their own composer. `speech.status` always works, with no engine
 * too (it says why not).
 */

/** The host's `speech` option. All parts are optional: a test passes a fake engine and a fake fetch. */
export type SpeechOptions = {
  /** The data folder; the model is stored in `<dataDir>/speech/<revision>/`. Default `data` in the working directory. */
  readonly dataDir?: string;
  /** The engine driver (default `ChildEngineDriver`: transcribe-cpp in a Bun child). */
  readonly engine?: SpeechEngineDriver;
  /** The fetch of the model download (default the global one). */
  readonly fetch?: typeof fetch;
  /** Service timings (tests shorten them). */
  readonly service?: Partial<Pick<SpeechServiceOptions, "idleUnloadMs" | "vad" | "backlog">>;
  /** The platform and architecture reported by `speech.status` (default the process's). */
  readonly platform?: string;
  readonly arch?: string;
};

export type CallerInput = { readonly caller: AiCaller };

export type SpeechStatusView = {
  readonly availability: { readonly available: boolean; readonly reason: string | null; readonly platform: string; readonly arch: string };
  readonly engine: string;
  readonly model: { readonly id: string; readonly name: string; readonly sizeBytes: number; readonly sha256: string; readonly revision: string; readonly licence: string; readonly sourceUrl: string };
  readonly modelState: ModelStatus;
};

/** The engine driver, model manager and session service of one host; made at the first speech call. */
export class SpeechState {
  readonly driver: SpeechEngineDriver;
  readonly models: ModelManager;
  readonly service: SpeechService;
  private readonly platform: string;
  private readonly arch: string;

  constructor(options: SpeechOptions) {
    const dataDir = resolve(options.dataDir ?? "data");
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.driver = options.engine ?? new ChildEngineDriver({ dataDir, platform: this.platform, arch: this.arch });
    this.models = new ModelManager({ dataDir, ...(options.fetch === undefined ? {} : { fetch: options.fetch }) });
    this.service = new SpeechService({ driver: this.driver, models: this.models, ...options.service });
  }

  status(): SpeechStatusView {
    const availability = this.driver.availability();
    const model = this.models.model;
    return {
      availability: { available: availability.available, reason: availability.available ? null : availability.reason, platform: this.platform, arch: this.arch },
      engine: this.driver.name,
      model: { id: model.id, name: model.name, sizeBytes: model.sizeBytes, sha256: model.sha256, revision: model.revision, licence: model.licence, sourceUrl: model.sourceUrl },
      modelState: this.models.status(),
    };
  }

  /** The refusal when the device has no engine. */
  requireAvailable(): void {
    const availability = this.driver.availability();
    if (!availability.available) {
      throw new SpeechError(AiErrorCode.SpeechNotAvailable, availability.reason);
    }
  }
}

export function hostSpeechStatus(state: SpeechState, _input: CallerInput): SpeechStatusView {
  return state.status();
}

export function hostSpeechDownload(state: SpeechState, input: CallerInput & { readonly consent: boolean; readonly modelId?: string | undefined }): ModelStatus {
  if (!input.consent) {
    throw new SpeechError(AiErrorCode.SpeechConsentRequired, "downloading the speech model needs the person's consent");
  }
  if (input.modelId !== undefined && input.modelId !== state.models.model.id) {
    throw new SpeechError(AiErrorCode.InvalidInput, `no speech model ${input.modelId}`);
  }
  state.requireAvailable();
  return state.models.download(true);
}

export function hostSpeechDownloadCancel(state: SpeechState, _input: CallerInput): ModelStatus {
  state.requireAvailable();
  return state.models.cancel();
}

export function hostSpeechStart(state: SpeechState, input: CallerInput & { readonly language?: string | undefined; readonly run?: number | undefined }): Promise<{ readonly sessionId: string; readonly run: number }> {
  return state.service.start({ language: input.language, run: input.run ?? 0 });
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

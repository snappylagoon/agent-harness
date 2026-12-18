import { DEFAULT_DICTATION_MODEL, SpeechDestination, SpeechEventKind, SpeechModelState, SpeechQuality, speechDestination } from "@agent-harness/core/Speech";
import type { SpeechQuality as Quality } from "@agent-harness/core/Speech";
import { fail } from "@agent-harness/client-sdk/testing";
import type { Script, StreamScript } from "@agent-harness/client-sdk/testing";

import type { DemoContext } from "./Context";

// The dictation of the demo world, in memory with a scripted engine (what `speech.*` does on a host, docs/DICTATION.md; the audio frames carry PCM16 little-endian base64, the demo does not decode them): four local models, each starting not downloaded;
// `speech.download` starts one (default parakeet-tdt-v3) and every `speech.status` after that advances each running download by half until it is ready (no timers, so a test sees each step); `speech.model_remove` deletes a ready one;
// `speech.start` is refused for a remote address without a `speech.consent` (speech_consent_required), for the local one until the model is ready, and while a session is open; the second audio frame yields one partial draft (phraseSeq 1) and the third one scripted phrase, and
// `speech.stop` sends its `final` (or `empty` when no frame was heard, or nothing with `cancel`) and then `ended`. Every event carries the client's run.

const localId = (address: string): string => address.slice(address.indexOf(":") + 1);

export const DEMO_PHRASE = "this is a scripted phrase";
const PHRASE_AFTER_FRAMES = 3;
const PARTIAL_AT_FRAME = 2;
const DOWNLOAD_STEP_PERCENT = 50;

type DemoModel = { readonly id: string; readonly name: string; readonly description: string; readonly quality: Quality; readonly recommended: boolean; readonly languages: string[]; readonly sizeBytes: number; readonly licence: string };
const EUROPEAN = ["bg", "hr", "cs", "da", "nl", "en", "et", "fi", "fr", "de", "el", "hu", "it", "lv", "lt", "mt", "pl", "pt", "ro", "ru", "sk", "sl", "es", "sv", "uk"];
const DEMO_MODELS: readonly DemoModel[] = [
  { id: "parakeet-tdt-v3", name: "Parakeet TDT v3", description: "Accurate and fast in 25 European languages. The suggested model.", quality: SpeechQuality.Good, recommended: true, languages: EUROPEAN, sizeBytes: 739_508_576, licence: "CC-BY-4.0" },
  { id: "whisper-large-v3-turbo", name: "Whisper Large v3 Turbo", description: "Accurate in about 100 languages. Large download; slow on a CPU.", quality: SpeechQuality.Good, recommended: false, languages: [...EUROPEAN, "zh", "ja", "ko", "ar", "hi", "tr"], sizeBytes: 886_381_760, licence: "Apache-2.0" },
  { id: "parakeet-tdt-v2", name: "Parakeet TDT v2", description: "Accurate English only.", quality: SpeechQuality.Good, recommended: false, languages: ["en"], sizeBytes: 729_574_912, licence: "CC-BY-4.0" },
  { id: "whisper-tiny", name: "Whisper Tiny", description: "Smallest and fastest. Many languages, but it makes many mistakes.", quality: SpeechQuality.Poor, recommended: false, languages: [...EUROPEAN, "zh", "ja", "ko", "ar", "hi", "tr"], sizeBytes: 45_981_088, licence: "Apache-2.0" },
];
type ModelState = { state: string; percent: number | null };

type Event = { readonly kind: string; readonly run: number; readonly text?: string; readonly phraseSeq?: number };
type Session = { readonly id: string; readonly run: number; frames: number; expectedSeq: number; ended: boolean; events: { cursor: string; event: Event }[]; waiters: (() => void)[] };

export type DemoSpeech = { readonly script: Script; readonly streams: StreamScript };

export function createSpeech(context: DemoContext): DemoSpeech {
  const models = new Map<string, ModelState>(DEMO_MODELS.map((entry) => [entry.id, { state: SpeechModelState.NotDownloaded, percent: null }]));
  const modelIdOf = (params: Record<string, unknown>): string => (typeof params.modelId === "string" && params.modelId !== "" ? params.modelId : localId(DEFAULT_DICTATION_MODEL));
  const stateOf = (id: string): ModelState => {
    const found = models.get(id);
    if (found === undefined) {
      throw fail("invalid_input", `No speech model ${id}`);
    }
    return found;
  };
  let session: Session | null = null;
  const sessions = new Map<string, Session>();
  const consented = new Set<string>();
  const isLocal = (address: string): boolean => address.split(":")[0] === "local";
  const addressOf = (params: Record<string, unknown>): string => (typeof params.model === "string" && params.model !== "" ? params.model : DEFAULT_DICTATION_MODEL);

  const status = (id: string) => {
    const { state, percent } = stateOf(id);
    return { state, percent, error: null, reason: null };
  };
  const find = (id: string): Session => {
    const found = sessions.get(id);
    if (found === undefined) {
      throw fail("speech_session_not_found", `No dictation session ${id}`);
    }
    return found;
  };
  const emit = (target: Session, event: Event): void => {
    target.events.push({ cursor: String(target.events.length + 1), event });
    for (const waiter of target.waiters.splice(0)) {
      waiter();
    }
  };
  const advance = (): void => {
    for (const [id, model] of models) {
      if (model.state === SpeechModelState.Downloading) {
        const percent = (model.percent ?? 0) + DOWNLOAD_STEP_PERCENT;
        models.set(id, percent >= 100 ? { state: SpeechModelState.Ready, percent: null } : { state: SpeechModelState.Downloading, percent });
      }
    }
  };
  const row = (entry: DemoModel) => ({ id: entry.id, name: entry.name, description: entry.description, quality: entry.quality, recommended: entry.recommended, languages: entry.languages, sizeBytes: entry.sizeBytes, sha256: "0".repeat(64), revision: "demo", licence: entry.licence, sourceUrl: `https://example.invalid/${entry.id}` });

  const script: Script = {
    "speech.status": (params) => {
      advance();
      const address = addressOf(params);
      const asked = DEMO_MODELS.find((entry) => entry.id === localId(isLocal(address) ? address : DEFAULT_DICTATION_MODEL)) ?? DEMO_MODELS[0]!;
      return {
        availability: { available: true, reason: null, platform: "demo", arch: "demo" },
        engine: "demo (scripted)",
        model: row(asked),
        modelState: status(asked.id),
        models: DEMO_MODELS.map((entry) => ({ ...row(entry), status: status(entry.id) })),
        backend: { useGpu: false, active: null, gpuFallback: null },
        destination: { state: speechDestination({ local: isLocal(address), consented: consented.has(address) }), model: address },
      };
    },
    "speech.consent": (params) => {
      const address = addressOf(params);
      if (params.granted === true) {
        consented.add(address);
      } else {
        consented.delete(address);
      }
      return { model: address, granted: isLocal(address) || consented.has(address) };
    },
    "speech.download": (params) => {
      const id = modelIdOf(params);
      const model = stateOf(id);
      if (model.state === SpeechModelState.NotDownloaded || model.state === SpeechModelState.Failed) {
        models.set(id, { state: SpeechModelState.Downloading, percent: 0 });
      }
      return status(id);
    },
    "speech.download_cancel": (params) => {
      const id = modelIdOf(params);
      if (stateOf(id).state === SpeechModelState.Downloading) {
        models.set(id, { state: SpeechModelState.NotDownloaded, percent: null });
      }
      return status(id);
    },
    "speech.model_remove": (params) => {
      const id = modelIdOf(params);
      if (stateOf(id).state !== SpeechModelState.NotDownloaded) {
        models.set(id, { state: SpeechModelState.NotDownloaded, percent: null });
      }
      return status(id);
    },
    "speech.start": (params) => {
      const address = addressOf(params);
      const destination = speechDestination({ local: isLocal(address), consented: consented.has(address) });
      if (destination === SpeechDestination.RemoteNeedsConsent) {
        throw fail("speech_consent_required", `Consent is needed before audio goes to ${address}`);
      }
      if (destination === SpeechDestination.Local && stateOf(localId(address)).state !== SpeechModelState.Ready) {
        throw fail("speech_model_missing", "The speech model is not downloaded");
      }
      if (session !== null && !session.ended) {
        throw fail("speech_session_busy", "A dictation session is already open");
      }
      const run = typeof params.run === "number" ? params.run : 0;
      session = { id: context.nextId("speech"), run, frames: 0, expectedSeq: 0, ended: false, events: [], waiters: [] };
      sessions.set(session.id, session);
      return { sessionId: session.id, run };
    },
    "speech.audio": (params) => {
      const target = find(String(params.sessionId));
      target.frames += 1;
      target.expectedSeq = Number(params.seq) + 1;
      if (target.frames === PARTIAL_AT_FRAME) {
        emit(target, { kind: SpeechEventKind.Partial, run: target.run, text: DEMO_PHRASE.slice(0, 12), phraseSeq: 1 });
      }
      if (target.frames === PHRASE_AFTER_FRAMES) {
        emit(target, { kind: SpeechEventKind.Phrase, run: target.run, text: DEMO_PHRASE });
      }
      return { acceptedSeq: Number(params.seq) };
    },
    "speech.stop": (params) => {
      const target = find(String(params.sessionId));
      if (!target.ended) {
        if (params.cancel !== true) {
          emit(target, target.frames >= PHRASE_AFTER_FRAMES ? { kind: SpeechEventKind.Final, run: target.run, text: DEMO_PHRASE } : { kind: SpeechEventKind.Empty, run: target.run });
        }
        emit(target, { kind: SpeechEventKind.Ended, run: target.run });
        target.ended = true;
      }
      return { stopped: true };
    },
  };

  const streams: StreamScript = {
    "speech.follow": (params, request) => {
      const target = find(String(params.sessionId));
      let at = typeof params.after === "string" ? Number(params.after) : 0;
      return (async function* follow() {
        for (;;) {
          if (request.signal?.aborted === true) {
            return;
          }
          const next = target.events[at];
          if (next !== undefined) {
            at += 1;
            yield next;
            if (next.event.kind === SpeechEventKind.Ended) {
              return;
            }
            continue;
          }
          await new Promise<void>((resolve) => {
            target.waiters.push(resolve);
            request.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
        }
      })();
    },
  };
  return { script, streams };
}

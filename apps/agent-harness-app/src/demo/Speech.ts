import { DEFAULT_DICTATION_MODEL, SpeechDestination, SpeechEventKind, SpeechModelState, speechDestination } from "@agent-harness/core/Speech";
import { fail } from "@agent-harness/client-sdk/testing";
import type { Script, StreamScript } from "@agent-harness/client-sdk/testing";

import type { DemoContext } from "./Context";

// The dictation of the demo world, in memory with a scripted engine (what `speech.*` does on a host, docs/DICTATION.md; the audio frames carry PCM16 little-endian base64, the demo does not decode them): the model starts not downloaded;
// `speech.download` starts it and every `speech.status` after that advances the download by half until it is ready (no timers, so a test sees each step);
// `speech.start` is refused for a remote address without a `speech.consent` (speech_consent_required), for the local one until the model is ready, and while a session is open; the third audio frame of a session yields one scripted phrase, and
// `speech.stop` sends its `final` (or `empty` when no frame was heard, or nothing with `cancel`) and then `ended`. Every event carries the client's run.

export const DEMO_PHRASE = "this is a scripted phrase";
const PHRASE_AFTER_FRAMES = 3;
const DOWNLOAD_STEP_PERCENT = 50;

type Event = { readonly kind: string; readonly run: number; readonly text?: string };
type Session = { readonly id: string; readonly run: number; frames: number; expectedSeq: number; ended: boolean; events: { cursor: string; event: Event }[]; waiters: (() => void)[] };

export type DemoSpeech = { readonly script: Script; readonly streams: StreamScript };

export function createSpeech(context: DemoContext): DemoSpeech {
  let model: { state: string; percent: number | null } = { state: SpeechModelState.NotDownloaded, percent: null };
  let session: Session | null = null;
  const sessions = new Map<string, Session>();
  const consented = new Set<string>();
  const isLocal = (address: string): boolean => address.split(":")[0] === "local";
  const addressOf = (params: Record<string, unknown>): string => (typeof params.model === "string" && params.model !== "" ? params.model : DEFAULT_DICTATION_MODEL);

  const modelState = () => ({ state: model.state, percent: model.percent, error: null });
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
    if (model.state === SpeechModelState.Downloading) {
      const percent = (model.percent ?? 0) + DOWNLOAD_STEP_PERCENT;
      model = percent >= 100 ? { state: SpeechModelState.Ready, percent: null } : { state: SpeechModelState.Downloading, percent };
    }
  };

  const script: Script = {
    "speech.status": (params) => {
      advance();
      const address = addressOf(params);
      return {
        availability: { available: true, reason: null, platform: "demo", arch: "demo" },
        engine: "demo (scripted)",
        model: { id: "demo-model", name: "Demo speech model", sizeBytes: 45981088, sha256: "0".repeat(64), revision: "demo", licence: "MIT", sourceUrl: "https://example.invalid/demo-model" },
        modelState: modelState(),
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
    "speech.download": () => {
      if (model.state === SpeechModelState.NotDownloaded || model.state === SpeechModelState.Failed) {
        model = { state: SpeechModelState.Downloading, percent: 0 };
      }
      return modelState();
    },
    "speech.download_cancel": () => {
      if (model.state === SpeechModelState.Downloading) {
        model = { state: SpeechModelState.NotDownloaded, percent: null };
      }
      return modelState();
    },
    "speech.start": (params) => {
      const address = addressOf(params);
      const destination = speechDestination({ local: isLocal(address), consented: consented.has(address) });
      if (destination === SpeechDestination.RemoteNeedsConsent) {
        throw fail("speech_consent_required", `Consent is needed before audio goes to ${address}`);
      }
      if (destination === SpeechDestination.Local && model.state !== SpeechModelState.Ready) {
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

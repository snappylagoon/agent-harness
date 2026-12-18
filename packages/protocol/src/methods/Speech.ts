import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { SubscriptionResult } from "../ws/Messages";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Id } from "../wire/Primitives";
import { SPEECH_BACKENDS, SPEECH_DESTINATIONS, SPEECH_DOWNLOAD_FAILURES, SPEECH_EVENT_KINDS, SPEECH_MODEL_STATES, SPEECH_QUALITIES, SPEECH_EARLIES, SPEECH_VADS } from "../wire/Speech";
import { WatchGap } from "./Subscriptions";

// The speech domain (docs/specs/2026-12-16-dictation-transcription-client-plan.md): dictation into the composer. The host cuts the audio
// into phrases and sends each one to a transcription client: the local engine on the device, or a remote model whose address the person
// consented to (`speech.consent`). `speech.status` says whether the local engine can run, where the model stands and where the audio
// would go, `speech.download` fetches the pinned local model (only with consent), `speech.start` opens the one dictation session,
// `speech.audio` sends 100 ms frames of 16 kHz mono PCM16 (little-endian, base64) over the socket, `speech.follow` pushes the phrases,
// `speech.stop` ends the session. The client's `run` counter is echoed on every event so a
// late event of an older run is dropped.

const str = z.string();
const int = z.number().int();
const sessionId = Id.meta({ description: "The dictation session's id (from `speech.start`)" });
const run = int.min(0).meta({ description: "The client's run counter, echoed on every event of the session" });

const modelAddress = str.min(1).meta({ description: "A transcription model address, provider:model (for example local:parakeet-tdt-v3)" });

const NEW = { host: "NEW", hostStatus: "NEW" } as const;

/** Whether the host can dictate on this device, and why not. */
export const SpeechAvailability = z.object({
  available: z.boolean(),
  reason: str.nullable().meta({ description: "Why not, when `available` is false (for example no engine for this platform and architecture); null when available" }),
  platform: str.meta({ description: "The host's platform: win32, darwin or linux" }),
  arch: str.meta({ description: "The host's architecture: x64 or arm64" }),
});

/** One local model: what is downloaded, from where, under which licence, and how good it is. */
export const SpeechModelEntry = z.object({
  id: str.meta({ description: "The catalogue id; the address of the model is local:<id>" }),
  name: str,
  description: str.meta({ description: "One line for the model table" }),
  quality: z.enum(SPEECH_QUALITIES).meta({ description: "How well it transcribes: poor, fair or good (the mean error rate of a bench, see docs/DICTATION.md)" }),
  recommended: z.boolean().meta({ description: "The model the app suggests (one in the list)" }),
  languages: z.array(str).meta({ description: "BCP-47 base codes the model transcribes, or [\"*\"] for any language. Language \"auto\" needs more than one" }),
  size_bytes: int.min(0),
  sha256: str.meta({ description: "The checksum the download is verified against" }),
  revision: str.meta({ description: "The pinned revision of the source" }),
  licence: str,
  source_url: str,
});

/** Where the model stands: `percent` while downloading, `error` (an error code) when failed. */
export const SpeechModelStatus = z.object({
  state: z.enum(SPEECH_MODEL_STATES),
  percent: z.number().min(0).max(100).nullable().meta({ description: "The download progress while `state` is downloading, else null" }),
  error: str.nullable().meta({ description: "The error code of a failed download, else null" }),
  reason: z.enum(SPEECH_DOWNLOAD_FAILURES).nullable().meta({ description: "Why a failed download failed (network, checksum, disk_full, unknown), else null" }),
});

/** A catalogue model with where its download stands: a row of the model table. */
export const SpeechModelListing = SpeechModelEntry.extend({ status: SpeechModelStatus });

export const SpeechStatus = z.object({
  availability: SpeechAvailability,
  engine: str.meta({ description: "The engine's name" }),
  model: SpeechModelEntry.meta({ description: "The model of the asked address when it is a local catalogue model, else the pinned default (older callers; `models` has all)" }),
  model_state: SpeechModelStatus.meta({ description: "Where `model` stands" }),
  models: z.array(SpeechModelListing).meta({ description: "Every local model of the catalogue, in table order, each with its download state" }),
  backend: z
    .object({
      use_gpu: z.boolean().meta({ description: "The last session's `use_gpu`" }),
      active: z.enum(SPEECH_BACKENDS).nullable().meta({ description: "The backend of the loaded model; null while no model is loaded" }),
      gpu_fallback: str.nullable().meta({ description: "Why the GPU was not used though asked (the GPU load failed and the CPU was used); null otherwise" }),
    })
    .meta({ description: "Where the local engine runs" }),
  destination: z
    .object({
      state: z.enum(SPEECH_DESTINATIONS),
      model: str.meta({ description: "The address of the model the destination is for" }),
    })
    .meta({ description: "Where the audio of a dictation with this model goes: local, remote_needs_consent or remote" }),
});

/** One vocabulary entry of a session. */
export const SpeechVocabularyEntry = z.strictObject({
  term: str.min(1).max(100).meta({ description: "The word or phrase as the person wants it written" }),
  heard_as: str.max(100).optional().meta({ description: "What the engine tends to write instead: whole-word, case-insensitive occurrences of it become the term. Absent: the term is only a spelling hint for the engine" }),
});

/** What `speech.follow` pushes (the gap marker first: a loose event object must not swallow it). */
export const SpeechStreamEvent = z.union([
  WatchGap,
  z.object({ kind: z.literal("partial"), run, text: str, phrase_seq: z.number().int().min(1).meta({ description: "The number the open phrase will get; the next `phrase` replaces this draft" }) }),
  z.object({ kind: z.literal("phrase"), run, text: str }),
  z.object({ kind: z.literal("final"), run, text: str }),
  z.object({ kind: z.literal("empty"), run }),
  z.object({ kind: z.literal("error"), run, code: str, detail: str.optional().meta({ description: "The engine's own message, cut to 200 characters (the host log has the same line); a client may show it with the failure" }) }),
  z.object({ kind: z.literal("ended"), run }),
]);

export { SPEECH_EVENT_KINDS };

export const speech = methodsOf([
  defineMethod({
    method: "speech.status",
    transport: "rest+ws",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/speech`, status: 200 },
    summary: "Whether the host has the local engine (platform, architecture, reason), the engine, every local model of the catalogue with its quality, languages, licence, source and download state, the model of the given address, the backend the engine runs on, and where the audio of the given model goes",
    params: z.strictObject({ model: modelAddress.optional().meta({ description: "The model address to report the destination for (and `model` and `model_state` of); default local:parakeet-tdt-v3" }) }),
    result: SpeechStatus,
    errors: [],
    scope: Scope.SpeechRead,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "speech.download",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/speech/download`, status: 200 },
    summary: "Download a local speech model of the catalogue, only with the person's consent (`consent: true`); a repeat while downloading or ready answers the current state. Downloads of different models run side by side",
    params: z.strictObject({
      consent: z.literal(true).meta({ description: "The person agreed to the download (size, licence and source shown)" }),
      model_id: str.optional().meta({ description: "A model id from `speech.status`; default the suggested one (parakeet-tdt-v3)" }),
    }),
    result: SpeechModelStatus,
    errors: ["speech_not_available", "speech_consent_required", "speech_download_failed", "invalid_input"],
    scope: Scope.SpeechWrite,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "speech.download_cancel",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/speech/download/cancel`, status: 200 },
    summary: "Cancel a running model download; the partial file is removed",
    params: z.strictObject({ model_id: str.optional().meta({ description: "A model id from `speech.status`; default the suggested one (parakeet-tdt-v3)" }) }),
    result: SpeechModelStatus,
    errors: ["speech_not_available", "invalid_input"],
    scope: Scope.SpeechWrite,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "speech.model_remove",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/speech/models/{model_id}/remove`, status: 200 },
    summary: "Delete a downloaded model's file; a running download of it is cancelled instead, a model that is not downloaded stays so. The state after is not_downloaded",
    params: z.strictObject({ model_id: str.min(1).meta({ description: "A model id from `speech.status`" }) }),
    result: SpeechModelStatus,
    errors: ["invalid_input"],
    scope: Scope.SpeechWrite,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "speech.start",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/speech/sessions`, status: 200 },
    summary: "Open the dictation session (one at a time); refused for a remote model without consent, and for the local one unless the engine runs here and the model is ready. Follow it with `speech.follow`, feed it with `speech.audio`",
    params: z.strictObject({
      model: modelAddress.optional().meta({ description: "The transcription model address; default local:parakeet-tdt-v3" }),
      language: str.optional().meta({ description: "A language code (for example en); default the engine's own detection" }),
      run: run.default(0),
      remove_fillers: z.boolean().default(false).meta({ description: "Take um, uh, er and ah out of every phrase and of the final text" }),
      vocabulary: z.array(SpeechVocabularyEntry).max(200).default([]).meta({ description: "Words and phrases the person wants spelled their way (at most 200)" }),
      vad: z.enum(SPEECH_VADS).optional().meta({ description: "The voice activity detector: energy (a fixed level) or adaptive (follows the noise floor of the room); absent means energy" }),
      early: z.enum(SPEECH_EARLIES).optional().meta({ description: "Early transcription: auto starts a speculative transcription on a quiet phrase end (local models only); off never does; absent means auto" }),
      use_gpu: z.boolean().default(false).meta({ description: "Try the GPU for a local model; on any load failure the CPU is used and `speech.status` `backend.gpu_fallback` says why. Absent means false" }),
      keep_loaded_s: int.min(0).max(86400).optional().meta({ description: "Seconds the local engine stays loaded while idle (host-wide, the last value wins); absent leaves the timer as it was (default 900)" }),
    }),
    result: z.object({ session_id: Id, run }),
    errors: ["speech_not_available", "speech_consent_required", "speech_model_missing", "speech_session_busy", "speech_engine_failed", "invalid_input"],
    scope: Scope.SpeechWrite,
    ...NEW,
    idempotent: false,
  }),
  defineMethod({
    method: "speech.audio",
    transport: "ws",
    summary: "One frame of audio (100 ms, 16 kHz mono PCM16 little-endian, 3200 bytes, base64); the ack carries the accepted `seq` and means the host holds the frame in its queue (at most 300 frames, 30 s); a full queue answers `speech_backpressure` and the same `seq` is sent again",
    params: z.strictObject({
      session_id: sessionId,
      run,
      seq: int.min(0).meta({ description: "The frame's number, rising by one" }),
      pcm_b64: str.meta({ description: "PCM16 little-endian samples (Int16), base64; 3200 bytes for a 100 ms frame, at most 6400" }),
    }),
    result: z.object({ accepted_seq: int.min(0) }),
    errors: ["speech_session_not_found", "speech_engine_failed", "speech_backpressure", "invalid_input"],
    scope: Scope.SpeechWrite,
    ...NEW,
    idempotent: false,
  }),
  defineMethod({
    method: "speech.consent",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/speech/consent`, status: 200 },
    summary: "Record that the person agrees (or no longer agrees) to send dictation audio to a remote transcription model; a local address always answers granted",
    params: z.strictObject({
      model: modelAddress,
      granted: z.boolean().meta({ description: "True to allow sending audio to this address, false to withdraw" }),
    }),
    result: z.object({ model: str, granted: z.boolean() }),
    errors: ["invalid_input"],
    scope: Scope.SpeechWrite,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "speech.stop",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/speech/sessions/{session_id}/stop`, status: 200 },
    summary: "End the session: the last phrase is flushed and `final` follows; with `cancel` the audio is discarded and nothing is transcribed",
    params: z.strictObject({
      session_id: sessionId,
      run,
      cancel: z.boolean().optional().meta({ description: "Discard what was not transcribed yet" }),
    }),
    result: z.object({ stopped: z.boolean() }),
    errors: ["speech_session_not_found", "speech_engine_failed"],
    scope: Scope.SpeechWrite,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "speech.follow",
    transport: "ws",
    summary: "The events of a dictation session: `partial` (text, phrase_seq: a draft of the open phrase, local models only), `phrase` (text), `final` (text), `empty` (nothing heard), `error` (code), `ended`; each carries the client's `run`",
    params: z.strictObject({ session_id: sessionId, after: str.optional() }),
    result: SubscriptionResult,
    errors: ["speech_session_not_found"],
    scope: Scope.SpeechWrite,
    stream: {
      sse: { route: `${HARNESS_PREFIX}/speech/sessions/{session_id}/events` },
      event: SpeechStreamEvent,
      cursor: "the event's seq (a positive integer as a string)",
      replay: "from `after`; a session keeps only its own short backlog. A gap marker says events were lost",
    },
    ...NEW,
    idempotent: true,
  }),
]);

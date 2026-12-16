import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { SubscriptionResult } from "../ws/Messages";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Id } from "../wire/Primitives";
import { SPEECH_EVENT_KINDS, SPEECH_MODEL_STATES } from "../wire/Speech";
import { WatchGap } from "./Subscriptions";

// The speech domain (docs/specs/2026-12-16-composer-dictation-plan.md): dictation into the composer. The host runs a speech engine on
// the device (no cloud). `speech.status` says whether it can and where the model stands, `speech.download` fetches the pinned model
// (only with consent), `speech.start` opens the one dictation session, `speech.audio` sends 100 ms frames of 16 kHz mono Float32 over the
// socket, `speech.follow` pushes the phrases, `speech.stop` ends the session. The client's `run` counter is echoed on every event so a
// late event of an older run is dropped.

const str = z.string();
const int = z.number().int();
const sessionId = Id.meta({ description: "The dictation session's id (from `speech.start`)" });
const run = int.min(0).meta({ description: "The client's run counter, echoed on every event of the session" });

const NEW = { host: "NEW", hostStatus: "NEW" } as const;

/** Whether the host can dictate on this device, and why not. */
export const SpeechAvailability = z.object({
  available: z.boolean(),
  reason: str.nullable().meta({ description: "Why not, when `available` is false (for example no engine for this platform and architecture); null when available" }),
  platform: str.meta({ description: "The host's platform: win32, darwin or linux" }),
  arch: str.meta({ description: "The host's architecture: x64 or arm64" }),
});

/** The pinned model: what is downloaded, from where, under which licence. */
export const SpeechModelEntry = z.object({
  id: str,
  name: str,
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
});

export const SpeechStatus = z.object({
  availability: SpeechAvailability,
  engine: str.meta({ description: "The engine's name" }),
  model: SpeechModelEntry,
  model_state: SpeechModelStatus,
});

/** What `speech.follow` pushes (the gap marker first: a loose event object must not swallow it). */
export const SpeechStreamEvent = z.union([
  WatchGap,
  z.object({ kind: z.literal("phrase"), run, text: str }),
  z.object({ kind: z.literal("final"), run, text: str }),
  z.object({ kind: z.literal("empty"), run }),
  z.object({ kind: z.literal("error"), run, code: str }),
  z.object({ kind: z.literal("ended"), run }),
]);

export { SPEECH_EVENT_KINDS };

export const speech = methodsOf([
  defineMethod({
    method: "speech.status",
    transport: "rest+ws",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/speech`, status: 200 },
    summary: "Whether the host can dictate (platform, architecture, reason), the engine, the pinned model with its licence and source, and where the model stands",
    params: z.strictObject({}),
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
    summary: "Download the pinned speech model, only with the person's consent (`consent: true`); a repeat while downloading or ready answers the current state",
    params: z.strictObject({
      consent: z.literal(true).meta({ description: "The person agreed to the download (size, licence and source shown)" }),
      model_id: str.optional().meta({ description: "A model id from `speech.status`; default the pinned one" }),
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
    params: z.strictObject({}),
    result: SpeechModelStatus,
    errors: ["speech_not_available"],
    scope: Scope.SpeechWrite,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "speech.start",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/speech/sessions`, status: 200 },
    summary: "Open the dictation session (one at a time); refused unless the model is ready. Follow it with `speech.follow`, feed it with `speech.audio`",
    params: z.strictObject({
      language: str.optional().meta({ description: "A language code (for example en); default the engine's own detection" }),
      run: run.default(0),
    }),
    result: z.object({ session_id: Id, run }),
    errors: ["speech_not_available", "speech_model_missing", "speech_session_busy", "speech_engine_failed", "invalid_input"],
    scope: Scope.SpeechWrite,
    ...NEW,
    idempotent: false,
  }),
  defineMethod({
    method: "speech.audio",
    transport: "ws",
    summary: "One frame of audio (100 ms, 16 kHz mono Float32, base64); at most 2 frames may be unacked, the ack carries the accepted `seq`",
    params: z.strictObject({
      session_id: sessionId,
      run,
      seq: int.min(0).meta({ description: "The frame's number, rising by one" }),
      pcm_b64: str.meta({ description: "Float32 little-endian samples, base64" }),
    }),
    result: z.object({ accepted_seq: int.min(0) }),
    errors: ["speech_session_not_found", "speech_engine_failed", "invalid_input"],
    scope: Scope.SpeechWrite,
    ...NEW,
    idempotent: false,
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
    summary: "The events of a dictation session: `phrase` (text), `final` (text), `empty` (nothing heard), `error` (code), `ended`; each carries the client's `run`",
    params: z.strictObject({ session_id: sessionId, after: str.optional() }),
    result: SubscriptionResult,
    errors: ["speech_session_not_found"],
    scope: Scope.SpeechWrite,
    stream: {
      event: SpeechStreamEvent,
      cursor: "the event's seq (a positive integer as a string)",
      replay: "from `after`; a session keeps only its own short backlog. A gap marker says events were lost",
    },
    ...NEW,
    idempotent: true,
  }),
]);

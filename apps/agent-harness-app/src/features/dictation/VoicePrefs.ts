// The person's voice preferences (Settings > Voice): the language, the microphone and how the shortcut behaves. App-only, kept in the browser storage of this
// window like the other app options; storage can be missing or hold junk, so every read is guarded and validated and the defaults apply.
import { DEFAULT_DICTATION_MODEL, SPEECH_EARLIES, SPEECH_VADS, SpeechEarly, SpeechVad } from "@agent-harness/core/Speech";
import { useSyncExternalStore } from "react";

import { ShortcutBehaviour } from "./Shortcut";

/** "auto" lets the engine detect the language; the others are the codes `speech.start` takes. */
export const VOICE_LANGUAGE_AUTO = "auto";
export const VOICE_LANGUAGES = [VOICE_LANGUAGE_AUTO, "en", "pt", "es", "fr", "de", "it", "nl"] as const;
export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number];

export interface VoicePrefs {
  readonly language: VoiceLanguage;
  /** null: the system default microphone. */
  readonly deviceId: string | null;
  readonly shortcutMode: ShortcutBehaviour;
  /** The transcription model address (provider:model) dictation uses; `speech.status` and `speech.start` take it. The default address until the person picks another one. */
  readonly model: string;
  /** Setting `dictation.live_text`: phrases go into the composer as the person speaks (true) or all at once when the recording ends (false). */
  readonly liveText: boolean;
  /** Setting `dictation.vad`: the speech detector (energy: fixed level; adaptive: follows the room noise). Read per session. */
  readonly vad: SpeechVad;
  /** Setting `dictation.early`: early transcription (auto: local models only; off: never). Read per session. */
  readonly early: SpeechEarly;
}

export const DEFAULT_VOICE_PREFS: VoicePrefs = { language: VOICE_LANGUAGE_AUTO, deviceId: null, shortcutMode: ShortcutBehaviour.Auto, model: DEFAULT_DICTATION_MODEL, liveText: true, vad: SpeechVad.Energy, early: SpeechEarly.Auto };

export const VOICE_PREFS_KEY = "agent-harness-app.voice";

/**
 * The stored shape: `version` 2 writes `model` only for a model the person picked that is not the default, so a change of the default reaches everyone
 * who never chose. Before version 2 the model was always written, and the only model the old page offered was the old default, so a stored
 * `local:whisper-tiny` without a version was never a choice: it reads as the default (one-time migration, done on read; the next write stores version 2).
 */
export const VOICE_PREFS_VERSION = 2;
export const LEGACY_DEFAULT_DICTATION_MODEL = "local:whisper-tiny";

/** The part of `Storage` this module uses; tests pass their own. */
export interface PrefsStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const SHORTCUT_BEHAVIOURS: readonly string[] = Object.values(ShortcutBehaviour);

/** What stored text means: a field that is missing or not valid falls back to its default. */
export function parseVoicePrefs(raw: string | null): VoicePrefs {
  let stored: unknown;
  try {
    stored = raw === null ? null : JSON.parse(raw);
  } catch {
    return DEFAULT_VOICE_PREFS;
  }
  if (typeof stored !== "object" || stored === null) return DEFAULT_VOICE_PREFS;
  const record = stored as Record<string, unknown>;
  const language = (VOICE_LANGUAGES as readonly unknown[]).includes(record.language) ? (record.language as VoiceLanguage) : DEFAULT_VOICE_PREFS.language;
  const deviceId = typeof record.deviceId === "string" && record.deviceId !== "" ? record.deviceId : null;
  const shortcutMode = typeof record.shortcutMode === "string" && SHORTCUT_BEHAVIOURS.includes(record.shortcutMode) ? (record.shortcutMode as ShortcutBehaviour) : DEFAULT_VOICE_PREFS.shortcutMode;
  const storedModel = typeof record.model === "string" && record.model !== "" ? record.model : null;
  const legacyPin = record.version !== VOICE_PREFS_VERSION && storedModel === LEGACY_DEFAULT_DICTATION_MODEL;
  const model = storedModel === null || legacyPin ? DEFAULT_VOICE_PREFS.model : storedModel;
  const liveText = typeof record.liveText === "boolean" ? record.liveText : DEFAULT_VOICE_PREFS.liveText;
  const vad = (SPEECH_VADS as readonly unknown[]).includes(record.vad) ? (record.vad as SpeechVad) : DEFAULT_VOICE_PREFS.vad;
  const early = (SPEECH_EARLIES as readonly unknown[]).includes(record.early) ? (record.early as SpeechEarly) : DEFAULT_VOICE_PREFS.early;
  return { language, deviceId, shortcutMode, model, liveText, vad, early };
}

function browserStore(): PrefsStore | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readVoicePrefs(store: PrefsStore | null = browserStore()): VoicePrefs {
  try {
    return parseVoicePrefs(store?.getItem(VOICE_PREFS_KEY) ?? null);
  } catch {
    return DEFAULT_VOICE_PREFS;
  }
}

const listeners = new Set<() => void>();
let snapshot: VoicePrefs | null = null;

const current = (): VoicePrefs => (snapshot ??= readVoicePrefs());

/** The language `speech.start` takes: undefined for auto. */
export const languageForWire = (prefs: VoicePrefs): string | undefined => (prefs.language === VOICE_LANGUAGE_AUTO ? undefined : prefs.language);

/** Change some preferences and keep them. A store that refuses leaves the choice for this window only. */
export function setVoicePrefs(change: Partial<VoicePrefs>, store: PrefsStore | null = browserStore()): VoicePrefs {
  snapshot = parseVoicePrefs(JSON.stringify({ version: VOICE_PREFS_VERSION, ...current(), ...change }));
  try {
    const { model, ...rest } = snapshot;
    store?.setItem(VOICE_PREFS_KEY, JSON.stringify({ version: VOICE_PREFS_VERSION, ...rest, ...(model === DEFAULT_VOICE_PREFS.model ? {} : { model }) }));
  } catch {
    // Not stored: the choice holds until the window closes.
  }
  listeners.forEach((listener) => listener());
  return snapshot;
}

/** Forget what is in memory (the tests, which swap the storage under it). */
export function resetVoicePrefs(): void {
  snapshot = null;
  listeners.forEach((listener) => listener());
}

/** The current preferences now (a session reads them at its start, so a change applies to the next dictation). */
export const currentVoicePrefs = current;

export function useVoicePrefs(): VoicePrefs {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    current,
    current,
  );
}

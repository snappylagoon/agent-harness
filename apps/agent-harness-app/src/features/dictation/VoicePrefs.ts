// The person's voice preferences (Settings > Voice): the language, the microphone and how the shortcut behaves. App-only, kept in the browser storage of this
// window like the other app options; storage can be missing or hold junk, so every read is guarded and validated and the defaults apply.
import { DEFAULT_DICTATION_MODEL } from "@agent-harness/core/Speech";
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
  /** The transcription model address (provider:model) dictation uses; `speech.status` and `speech.start` take it. */
  readonly model: string;
}

export const DEFAULT_VOICE_PREFS: VoicePrefs = { language: VOICE_LANGUAGE_AUTO, deviceId: null, shortcutMode: ShortcutBehaviour.Auto, model: DEFAULT_DICTATION_MODEL };

export const VOICE_PREFS_KEY = "agent-harness-app.voice";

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
  const model = typeof record.model === "string" && record.model !== "" ? record.model : DEFAULT_VOICE_PREFS.model;
  return { language, deviceId, shortcutMode, model };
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
  snapshot = parseVoicePrefs(JSON.stringify({ ...current(), ...change }));
  try {
    store?.setItem(VOICE_PREFS_KEY, JSON.stringify(snapshot));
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

import { beforeEach, describe, expect, test } from "bun:test";

import { ShortcutBehaviour } from "@agent-harness/app/features/dictation/Shortcut";
import {
  DEFAULT_VOICE_PREFS, languageForWire, readVoicePrefs, resetVoicePrefs, setVoicePrefs, type PrefsStore,
} from "@agent-harness/app/features/dictation/VoicePrefs";

// The voice preferences: defaults, junk in the storage, each shortcut mode, and a store that refuses.

const memory = (initial?: string): PrefsStore & { value: string | null } => {
  const store = { value: initial ?? null, getItem: () => store.value, setItem: (_key: string, value: string) => void (store.value = value) };
  return store;
};

beforeEach(resetVoicePrefs);

describe("reading", () => {
  test.each<[string, string | null]>([
    ["nothing stored", null],
    ["text that is not JSON", "{oops"],
    ["a JSON value that is not an object", "42"],
    ["null", "null"],
  ])("%s gives the defaults", (_name, raw) => {
    expect(readVoicePrefs(memory(raw ?? undefined))).toEqual(DEFAULT_VOICE_PREFS);
  });

  test.each<[string, object, object]>([
    ["an unknown language", { language: "xx" }, { language: "auto" }],
    ["an unknown shortcut mode", { shortcutMode: "shout" }, { shortcutMode: ShortcutBehaviour.Auto }],
    ["an empty device", { deviceId: "" }, { deviceId: null }],
    ["a device that is not text", { deviceId: 7 }, { deviceId: null }],
    ["an empty model", { model: "" }, { model: DEFAULT_VOICE_PREFS.model }],
    ["a model address", { model: "openai:whisper-1" }, { model: "openai:whisper-1" }],
    ["valid values", { language: "pt", deviceId: "mic-1", shortcutMode: ShortcutBehaviour.PushToTalk }, { language: "pt", deviceId: "mic-1", shortcutMode: ShortcutBehaviour.PushToTalk }],
  ])("%s", (_name, stored, expected) => {
    expect(readVoicePrefs(memory(JSON.stringify(stored)))).toMatchObject(expected);
  });

  test("a store that throws gives the defaults", () => {
    const broken: PrefsStore = { getItem: () => { throw new Error("blocked"); }, setItem: () => undefined };
    expect(readVoicePrefs(broken)).toEqual(DEFAULT_VOICE_PREFS);
  });
});

describe("writing", () => {
  test.each(Object.values(ShortcutBehaviour))("the %s mode is kept and read back", (mode) => {
    const store = memory();
    setVoicePrefs({ shortcutMode: mode }, store);
    expect(readVoicePrefs(store).shortcutMode).toBe(mode);
    expect(store.value).toContain(mode);
  });

  test("a change keeps the other fields", () => {
    const store = memory();
    setVoicePrefs({ language: "fr" }, store);
    expect(setVoicePrefs({ deviceId: "mic-2" }, store)).toEqual({ ...DEFAULT_VOICE_PREFS, language: "fr", deviceId: "mic-2" });
  });

  test("a store that refuses still holds the choice in memory", () => {
    const refusing: PrefsStore = { getItem: () => null, setItem: () => { throw new Error("full"); } };
    expect(setVoicePrefs({ language: "de" }, refusing).language).toBe("de");
  });

  test("auto is no language on the wire", () => {
    expect(languageForWire(DEFAULT_VOICE_PREFS)).toBeUndefined();
    expect(languageForWire({ ...DEFAULT_VOICE_PREFS, language: "es" })).toBe("es");
  });
});

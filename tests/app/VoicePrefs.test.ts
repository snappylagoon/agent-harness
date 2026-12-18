import { beforeEach, describe, expect, test } from "bun:test";

import { DEFAULT_DICTATION_MODEL, SpeechEarly, SpeechVad } from "@agent-harness/core/Speech";
import { ShortcutBehaviour } from "@agent-harness/app/features/dictation/Shortcut";
import {
  DEFAULT_VOICE_PREFS, LEGACY_DEFAULT_DICTATION_MODEL, VOICE_PREFS_VERSION, languageForWire, readVoicePrefs, resetVoicePrefs, setVoicePrefs, type PrefsStore,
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
    ["live text that is not a boolean", { liveText: "yes" }, { liveText: true }],
    ["live text off", { liveText: false }, { liveText: false }],
    ["a valid detector", { vad: SpeechVad.Adaptive }, { vad: SpeechVad.Adaptive }],
    ["an unknown detector", { vad: "loud" }, { vad: SpeechVad.Energy }],
    ["a detector that is not text", { vad: 3 }, { vad: SpeechVad.Energy }],
    ["early transcription off", { early: SpeechEarly.Off }, { early: SpeechEarly.Off }],
    ["an unknown early value", { early: "always" }, { early: SpeechEarly.Auto }],
    ["an early value that is not text", { early: true }, { early: SpeechEarly.Auto }],
    ["a stored object without the new fields", { language: "pt" }, { vad: SpeechVad.Energy, early: SpeechEarly.Auto }],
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

  test("the detector and early transcription are kept and read back", () => {
    const store = memory();
    setVoicePrefs({ vad: SpeechVad.Adaptive, early: SpeechEarly.Off }, store);
    expect(readVoicePrefs(store)).toMatchObject({ vad: SpeechVad.Adaptive, early: SpeechEarly.Off });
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

// The stored model is a choice, not a copy of the default: a change of the default reaches everyone who never chose, and the old code's pin of the old default is dropped once.
describe("the model choice", () => {
  test("the default is Parakeet TDT v3", () => {
    expect(DEFAULT_DICTATION_MODEL).toBe("local:parakeet-tdt-v3");
  });

  test.each<[string, object, string]>([
    ["the old default written by the old code (no version)", { model: LEGACY_DEFAULT_DICTATION_MODEL }, DEFAULT_DICTATION_MODEL],
    ["the old default written with a version (a choice)", { version: VOICE_PREFS_VERSION, model: LEGACY_DEFAULT_DICTATION_MODEL }, LEGACY_DEFAULT_DICTATION_MODEL],
    ["another model written by the old code", { model: "local:whisper-large-v3-turbo" }, "local:whisper-large-v3-turbo"],
  ])("%s reads as %s", (_name, stored, expected) => {
    expect(readVoicePrefs(memory(JSON.stringify(stored))).model).toBe(expected);
  });

  test.each<[string, string, boolean]>([
    ["the default", DEFAULT_DICTATION_MODEL, false],
    ["another local model", "local:whisper-tiny", true],
    ["a remote model", "openai:whisper-1", true],
  ])("picking %s %s stored", (_name, address, stored) => {
    const store = memory();
    setVoicePrefs({ model: address }, store);
    expect(JSON.parse(store.value!).model !== undefined).toBe(stored);
    expect(readVoicePrefs(store).model).toBe(address);
  });

  test("the old default picked after the migration stays chosen", () => {
    const store = memory();
    setVoicePrefs({ model: LEGACY_DEFAULT_DICTATION_MODEL }, store);
    expect(readVoicePrefs(store).model).toBe(LEGACY_DEFAULT_DICTATION_MODEL);
  });

  test("another change does not store the default model", () => {
    const store = memory();
    setVoicePrefs({ language: "fr" }, store);
    expect(JSON.parse(store.value!)).not.toHaveProperty("model");
  });
});

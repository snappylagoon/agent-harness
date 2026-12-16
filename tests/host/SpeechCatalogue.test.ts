import { describe, expect, test } from "bun:test";
import { DEFAULT_LOCAL_SPEECH_MODEL_ID, SpeechQuality, speechQualityOf } from "@agent-harness/core/Speech";
import { MODEL_CATALOGUE, modelEntry } from "@agent-harness/host/speech/Catalogue";

// The catalogue's pins. The model cards of the `local` provider are built from it (tests/core/LocalSpeech.test.ts), not copied in yaml.

describe("the model catalogue", () => {
  test("ids are unique and exactly one model is recommended", () => {
    expect(new Set(MODEL_CATALOGUE.map((entry) => entry.id)).size).toBe(MODEL_CATALOGUE.length);
    expect(MODEL_CATALOGUE.filter((entry) => entry.recommended).map((entry) => entry.id)).toEqual(["parakeet-tdt-v3"]);
  });

  test("the default model is the recommended one", () => {
    expect(modelEntry(DEFAULT_LOCAL_SPEECH_MODEL_ID)?.recommended).toBe(true);
  });

  test.each(MODEL_CATALOGUE.map((entry) => [entry.id, entry] as const))("%s is pinned to an immutable revision, a size and a sha256", (_id, entry) => {
    expect(entry.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(entry.url).toBe(`https://huggingface.co/handy-computer/${entry.url.split("/")[4]}/resolve/${entry.revision}/${entry.fileName}`);
    expect(entry.url).not.toContain("/main/");
    expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(entry.sizeBytes).toBeGreaterThan(40_000_000);
    expect(entry.fileName).toMatch(/-Q8_0\.gguf$/);
    expect(entry.licence).not.toBe("");
    expect(entry.sourceUrl).toContain(entry.revision);
    expect(entry.languages.length).toBeGreaterThan(0);
  });

  test.each([
    ["whisper-tiny", SpeechQuality.Poor, 45_981_088],
    ["whisper-large-v3-turbo", SpeechQuality.Good, 886_381_760],
    ["parakeet-tdt-v3", SpeechQuality.Good, 739_508_576],
    ["parakeet-tdt-v2", SpeechQuality.Good, 729_574_912],
    ["parakeet-unified-en", SpeechQuality.Good, 731_357_568],
    ["nemotron-3.5-asr", SpeechQuality.Fair, 751_094_240],
  ])("%s is rated %s from its measured error and is %p bytes", (id, quality, size) => {
    const entry = modelEntry(id)!;
    expect(entry.quality).toBe(quality);
    expect(speechQualityOf(entry.meanErrorPercent)).toBe(quality);
    expect(entry.sizeBytes).toBe(size);
  });

  test.each([["parakeet-tdt-v2", ["en"]], ["parakeet-unified-en", ["en"]]])("%s is English only", (id, languages) => {
    expect(modelEntry(id)!.languages).toEqual(languages);
  });
});

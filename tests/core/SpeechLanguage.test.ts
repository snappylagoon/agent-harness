import { describe, expect, test } from "bun:test";

import { SPEECH_ANY_LANGUAGE, SpeechQuality, speechLanguageBase, speechLanguageSupported, speechQualityOf } from "@agent-harness/core/Speech";

const ENGLISH = ["en"];
const EUROPEAN = ["en", "de", "fr"];

describe("speechLanguageSupported", () => {
  test.each<{ name: string; language: string; languages: readonly string[]; supported: boolean }>([
    { name: "a listed code", language: "de", languages: EUROPEAN, supported: true },
    { name: "a code that is not listed", language: "ja", languages: EUROPEAN, supported: false },
    { name: "a regional tag counts as its base code", language: "pt-BR", languages: ["pt", "en"], supported: true },
    { name: "an underscore tag and upper case too", language: "EN_us", languages: ENGLISH, supported: true },
    { name: "a regional tag of an unlisted language", language: "zh-TW", languages: EUROPEAN, supported: false },
    { name: "auto with a multilingual model", language: "auto", languages: EUROPEAN, supported: true },
    { name: "auto with an English-only model", language: "auto", languages: ENGLISH, supported: false },
    { name: "auto is case-insensitive", language: "AUTO", languages: EUROPEAN, supported: true },
    { name: "any language: a code", language: "xx", languages: [SPEECH_ANY_LANGUAGE], supported: true },
    { name: "any language: auto", language: "auto", languages: [SPEECH_ANY_LANGUAGE], supported: true },
    { name: "an empty list supports nothing", language: "en", languages: [], supported: false },
  ])("$name", ({ language, languages, supported }) => {
    expect(speechLanguageSupported(language, languages)).toBe(supported);
  });

  test.each([["pt-BR", "pt"], ["zh_Hans", "zh"], [" EN ", "en"], ["de", "de"]])("the base of %s is %s", (tag, base) => {
    expect(speechLanguageBase(tag)).toBe(base);
  });
});

describe("speechQualityOf", () => {
  test.each([
    [0, SpeechQuality.Good],
    [8, SpeechQuality.Good],
    [8.1, SpeechQuality.Fair],
    [20, SpeechQuality.Fair],
    [20.1, SpeechQuality.Poor],
    [34.9, SpeechQuality.Poor],
  ])("a mean error of %p percent is %s", (percent, quality) => {
    expect(speechQualityOf(percent)).toBe(quality);
  });
});

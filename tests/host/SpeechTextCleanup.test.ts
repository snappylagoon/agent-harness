import { describe, expect, test } from "bun:test";

import { applyVocabulary, cleanTranscript, removeFillers, stripNoiseTags, vocabularyHints } from "@agent-harness/host/speech/TextCleanup";

describe("removeFillers", () => {
  test.each([
    { name: "a filler in the middle", text: "I think um it works", out: "I think it works" },
    { name: "the commas around it", text: "I think, um, it works", out: "I think, it works" },
    { name: "case does not matter", text: "I think UM it works, Uh yes", out: "I think it works, yes" },
    { name: "at the start the next word takes the capital", text: "Um, I think so", out: "I think so" },
    { name: "at the start before a lower case word", text: "uh the plan", out: "The plan" },
    { name: "after a sentence end", text: "It works. Er, next item", out: "It works. Next item" },
    { name: "at the end", text: "That is all, um.", out: "That is all." },
    { name: "at the end without a mark", text: "That is all um", out: "That is all" },
    { name: "all four words", text: "um uh er ah done", out: "Done" },
    { name: "a filler before a mark", text: "Right, ah!", out: "Right!" },
    { name: "words that contain a filler stay", text: "The umbrella is here, her ahead of us, super", out: "The umbrella is here, her ahead of us, super" },
    { name: "hyphenated words stay", text: "uh-huh and um-hmm", out: "uh-huh and um-hmm" },
    { name: "a possessive stays", text: "the er's role", out: "the er's role" },
    { name: "only fillers", text: "um, uh", out: "" },
    { name: "no filler returns the text as is", text: "  spaced   text ", out: "  spaced   text " },
    { name: "another script is untouched", text: "über ändern", out: "über ändern" },
  ])("$name", ({ text, out }) => {
    expect(removeFillers(text)).toBe(out);
  });
});

describe("applyVocabulary", () => {
  test.each([
    { name: "a word heard another way", text: "we run cube er nets", vocabulary: [{ term: "Kubernetes", heardAs: "cube er nets" }], out: "we run Kubernetes" },
    { name: "case-insensitive", text: "Orca and ORCA and orca", vocabulary: [{ term: "Orca™", heardAs: "orca" }], out: "Orca™ and Orca™ and Orca™" },
    { name: "whole words only", text: "orcas swim, orca", vocabulary: [{ term: "Orca", heardAs: "orca" }], out: "orcas swim, Orca" },
    { name: "spaces in a phrase match any run of spaces", text: "git   hub is up", vocabulary: [{ term: "GitHub", heardAs: "git hub" }], out: "GitHub is up" },
    { name: "the longest phrase wins", text: "a b c", vocabulary: [{ term: "X", heardAs: "a b" }, { term: "Y", heardAs: "a b c" }], out: "Y" },
    { name: "one pass: no chaining", text: "one", vocabulary: [{ term: "two", heardAs: "one" }, { term: "three", heardAs: "two" }], out: "two" },
    { name: "a replacement with dollar signs is literal", text: "price", vocabulary: [{ term: "$1 $&", heardAs: "price" }], out: "$1 $&" },
    { name: "a regex mark in the phrase is literal", text: "c++ rocks", vocabulary: [{ term: "C++", heardAs: "c++" }], out: "C++ rocks" },
    { name: "a term without heard_as changes nothing", text: "kubernetes", vocabulary: [{ term: "Kubernetes" }], out: "kubernetes" },
    { name: "an empty heard_as is a hint only", text: "x", vocabulary: [{ term: "Y", heardAs: "  " }], out: "x" },
    { name: "no vocabulary", text: "x", vocabulary: [], out: "x" },
  ])("$name", ({ text, vocabulary, out }) => {
    expect(applyVocabulary(text, vocabulary)).toBe(out);
  });
});

describe("vocabularyHints", () => {
  test.each([
    { name: "only the terms without heard_as", vocabulary: [{ term: "Kubernetes" }, { term: "GitHub", heardAs: "git hub" }, { term: "Orca", heardAs: "" }], out: "Kubernetes, Orca" },
    { name: "none", vocabulary: [{ term: "GitHub", heardAs: "git hub" }], out: null },
    { name: "empty", vocabulary: [], out: null },
  ])("$name", ({ vocabulary, out }) => {
    expect(vocabularyHints(vocabulary)).toBe(out);
  });
});

test("cleanTranscript: the vocabulary first (a heard_as may hold a filler word), then the fillers, each only when asked", () => {
  const vocabulary = [{ term: "Kubernetes", heardAs: "cube er nets" }];
  expect(cleanTranscript("um we run cube er nets", { removeFillers: true, vocabulary })).toBe("We run Kubernetes");
  expect(cleanTranscript("um we run cube er nets", { removeFillers: false, vocabulary })).toBe("um we run Kubernetes");
  expect(cleanTranscript("er, um", { removeFillers: true, vocabulary })).toBe("");
});

describe("stripNoiseTags", () => {
  test.each([
    { name: "a bracket tag only", text: "[BLANK_AUDIO]", out: "" },
    { name: "a parenthesis tag only", text: "(coughs)", out: "" },
    { name: "a star tag only", text: "*laughs*", out: "" },
    { name: "music notes only", text: "♪ ♪", out: "" },
    { name: "several tags only", text: "[MUSIC] (applause) ♪", out: "" },
    { name: "a tag inside a sentence", text: "We ship [noise] on Friday (coughs), I think.", out: "We ship on Friday, I think." },
    { name: "non-Latin text is untouched", text: "今日は晴れです。Привет, мир", out: "今日は晴れです。Привет, мир" },
    { name: "plain text is untouched", text: "Hello there.", out: "Hello there." },
  ])("$name", ({ text, out }) => {
    expect(stripNoiseTags(text)).toBe(out);
  });

  test("cleanTranscript strips the tags always, so a tags-only phrase is empty", () => {
    expect(cleanTranscript("[BLANK_AUDIO]", { removeFillers: false, vocabulary: [] })).toBe("");
  });
});

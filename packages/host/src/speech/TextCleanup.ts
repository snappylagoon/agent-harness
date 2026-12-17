/**
 * The text cleanup of a dictation session (docs/DICTATION.md, "Session options"): pure functions, no engine. `removeFillers` takes the hesitation
 * words out; `applyVocabulary` puts the person's spelling in; `vocabularyHints` is what goes to the engine as a spelling hint.
 */

export type VocabularyEntry = {
  /** The word or phrase as the person wants it written. */
  readonly term: string;
  /** What the engine tends to write instead; when absent the entry is only a spelling hint. */
  readonly heardAs?: string | undefined;
};

export type CleanupOptions = {
  readonly removeFillers: boolean;
  readonly vocabulary: readonly VocabularyEntry[];
};

/** A letter, digit or underscore (a unicode "word" character). */
const WORD = "\\p{L}\\p{N}_";
/** The fillers, as whole words not part of a larger word or a hyphenated or apostrophe word (so `uh-huh` and `er's` stay). */
const FILLER = new RegExp(`(?<![${WORD}'’-])(um|uh|er|ah)(?![${WORD}'’-])[,;]?\\s*`, "giu");
const CAPITALIZE_NEXT = "\u0001";

/**
 * Remove "um", "uh", "er" and "ah" as whole words, any case, with the comma after them, and tidy the spacing and punctuation they leave:
 * a filler that opened a sentence passes its capital to the next word. Words that merely contain them (umbrella, her, ahead) stay.
 */
export function removeFillers(text: string): string {
  let removed = false;
  const stripped = text.replace(FILLER, (_match: string, _word: string, offset: number, whole: string) => {
    removed = true;
    return /(^|[.!?…]\s+)$/.test(whole.slice(0, offset)) ? CAPITALIZE_NEXT : "";
  });
  if (!removed) {
    return text;
  }
  return stripped
    .replace(new RegExp(`${CAPITALIZE_NEXT}\\s*(\\p{L})`, "gu"), (_match: string, letter: string) => letter.toUpperCase())
    .replaceAll(CAPITALIZE_NEXT, "")
    .replace(/[ \t]+([,.;:!?…])/g, "$1")
    .replace(/,\s*([,.;:!?…])/g, "$1")
    .replace(/^[\s,;.!?…]+/, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/** Bracketed or starred non-speech tags an engine writes for sound ("[BLANK_AUDIO]", "(coughs)", "*laughs*") and music notes. Content of up to 60 characters, no nesting. */
const NOISE_TAG = /\[[^\][\n]{0,60}\]|\([^()\n]{0,60}\)|\*[^*\n]{1,60}\*|[\u266A\u266B\u266C\u2669\u{1F3B5}\u{1F3B6}]+/gu;

/**
 * Remove the non-speech tags: `[..]`, `(..)`, `*..*` and music note characters. A text of only tags becomes empty; tags inside a sentence leave
 * the words around them with tidy spacing. Other text, in any script, is untouched.
 */
export function stripNoiseTags(text: string): string {
  if (!NOISE_TAG.test(text)) {
    NOISE_TAG.lastIndex = 0;
    return text;
  }
  NOISE_TAG.lastIndex = 0;
  return text
    .replace(NOISE_TAG, " ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([,.;:!?…])/g, "$1")
    .trim();
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const heardOf = (entry: VocabularyEntry): string => entry.heardAs?.trim() ?? "";

/**
 * Replace each `heardAs` of the vocabulary with its `term`: whole words, any case, spaces in a phrase match any run of spaces. One pass, so a term
 * is never replaced again by another entry; the longest phrase wins where two overlap. Entries without `heardAs` change nothing here.
 */
export function applyVocabulary(text: string, vocabulary: readonly VocabularyEntry[]): string {
  const replaced = new Map<string, string>();
  for (const entry of vocabulary) {
    const heard = heardOf(entry);
    if (heard !== "" && entry.term.trim() !== "") {
      replaced.set(heard.toLowerCase().replace(/\s+/g, " "), entry.term.trim());
    }
  }
  if (replaced.size === 0) {
    return text;
  }
  const phrases = [...replaced.keys()].sort((a, b) => b.length - a.length).map((phrase) => escapeRegExp(phrase).replaceAll(" ", "\\s+"));
  const pattern = new RegExp(`(?<![${WORD}])(?:${phrases.join("|")})(?![${WORD}])`, "giu");
  return text.replace(pattern, (match: string) => replaced.get(match.toLowerCase().replace(/\s+/g, " ")) ?? match);
}

/** The terms that have no `heardAs`, as one comma separated hint for the engine; null when there are none. */
export function vocabularyHints(vocabulary: readonly VocabularyEntry[]): string | null {
  const terms = vocabulary.filter((entry) => heardOf(entry) === "" && entry.term.trim() !== "").map((entry) => entry.term.trim());
  return terms.length === 0 ? null : terms.join(", ");
}

/**
 * The session's cleanup of one text: the noise tags always, then the vocabulary, then the fillers. The order lets a `heardAs` phrase hold a filler word ("cube er nets");
 * the cost is that a term that is itself a filler word is removed again.
 */
export function cleanTranscript(text: string, options: CleanupOptions): string {
  const spelled = applyVocabulary(stripNoiseTags(text), options.vocabulary);
  return (options.removeFillers ? removeFillers(spelled) : spelled).trim();
}


export type VocabularyEntry = {
  readonly term: string;
  readonly heardAs?: string | undefined;
};

export type CleanupOptions = {
  readonly removeFillers: boolean;
  readonly vocabulary: readonly VocabularyEntry[];
};

const WORD = "\\p{L}\\p{N}_";
const FILLER = new RegExp(`(?<![${WORD}'’-])(um|uh|er|ah)(?![${WORD}'’-])[,;]?\\s*`, "giu");
const CAPITALIZE_NEXT = "\u0001";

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

const NOISE_TAG = /\[[^\][\n]{0,60}\]|\([^()\n]{0,60}\)|\*[^*\n]{1,60}\*|[\u266A\u266B\u266C\u2669\u{1F3B5}\u{1F3B6}]+/gu;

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

export function vocabularyHints(vocabulary: readonly VocabularyEntry[]): string | null {
  const terms = vocabulary.filter((entry) => heardOf(entry) === "" && entry.term.trim() !== "").map((entry) => entry.term.trim());
  return terms.length === 0 ? null : terms.join(", ");
}

export function cleanTranscript(text: string, options: CleanupOptions): string {
  const spelled = applyVocabulary(stripNoiseTags(text), options.vocabulary);
  return (options.removeFillers ? removeFillers(spelled) : spelled).trim();
}

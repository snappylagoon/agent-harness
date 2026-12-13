/**
 * What a query is about, as words: the distinctive terms of a text and the share of them another text holds. The word
 * channel of every search (memory facts, session history) reads these.
 */

/**
 * Words too common to say what a text is about, English's: a statement is not "about" a question for sharing "the" with
 * it. Other languages' fall to the semantic channel (and to the judge), which is why this is a short list, not a model.
 */
const STOP_WORDS: ReadonlySet<string> = new Set(
  (
    "the a an and or but if of to in on at by for with from as is are was were be been being am do does did have has had " +
    "it its this that these those there here what which who whom whose when where why how i me my we our you your he she " +
    "they them their not no yes can could should would will shall may might must about into than then so too very just " +
    "tell please any some all out under over up down off also each both such ran"
  ).split(" "),
);

// scripts whose words are one or two characters: three letters is a sentence there
const IDEOGRAPHIC = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** The distinct words of a text that say something: lower case, three letters or more (two in Chinese, Japanese and Korean), not a stop word. */
export function queryTerms(text: string): string[] {
  const words = (text.match(/[\p{L}\p{N}_]+/gu) ?? []).map((word) => word.toLowerCase());
  const long = (word: string): boolean => [...word].length >= (IDEOGRAPHIC.test(word) ? 2 : 3);
  return [...new Set(words.filter((word) => long(word) && !STOP_WORDS.has(word)))];
}

/** The share, 0..1, of `terms` a text holds as a substring; 0 with no terms. */
export function lexicalCoverage(terms: readonly string[], statement: string): number {
  if (terms.length === 0) {
    return 0;
  }
  const lower = statement.toLowerCase();
  return terms.filter((term) => lower.includes(term)).length / terms.length;
}

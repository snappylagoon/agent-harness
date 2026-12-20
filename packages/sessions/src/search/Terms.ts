
const STOP_WORDS: ReadonlySet<string> = new Set(
  (
    "the a an and or but if of to in on at by for with from as is are was were be been being am do does did have has had " +
    "it its this that these those there here what which who whom whose when where why how i me my we our you your he she " +
    "they them their not no yes can could should would will shall may might must about into than then so too very just " +
    "tell please any some all out under over up down off also each both such ran"
  ).split(" "),
);

const IDEOGRAPHIC = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export function queryTerms(text: string): string[] {
  const words = (text.match(/[\p{L}\p{N}_]+/gu) ?? []).map((word) => word.toLowerCase());
  const long = (word: string): boolean => [...word].length >= (IDEOGRAPHIC.test(word) ? 2 : 3);
  return [...new Set(words.filter((word) => long(word) && !STOP_WORDS.has(word)))];
}

export function lexicalCoverage(terms: readonly string[], statement: string): number {
  if (terms.length === 0) {
    return 0;
  }
  const lower = statement.toLowerCase();
  return terms.filter((term) => lower.includes(term)).length / terms.length;
}

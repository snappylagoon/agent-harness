import { SampleSecret } from "./Names";

export function sampleScrub(text: string): { text: string; hits: number } | null {
  if (typeof text !== "string" || text === "") {
    return null;
  }
  let hits = 0;
  const out = text.replace(new RegExp(SampleSecret.Pattern.source, "g"), () => {
    hits += 1;
    return SampleSecret.Replacement;
  });
  return hits === 0 ? null : { text: out, hits };
}

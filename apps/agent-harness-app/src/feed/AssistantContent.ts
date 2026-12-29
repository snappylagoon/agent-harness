import { asArray, asDict } from "../lib/Json";
import type { Dict } from "../lib/Json";

/** Adjacent blocks of the same kind share a row; unlike sorting by kind, this preserves tool/text/thought order. */
export function assistantRuns(message: Dict): Dict[] {
  const runs: { role: string; content: Dict[] }[] = [];
  for (const raw of asArray(message.content)) {
    const part = asDict(raw);
    const last = runs[runs.length - 1];
    if (last !== undefined && last.content[0]?.kind === part.kind) last.content.push(part);
    else runs.push({ role: "assistant", content: [part] });
  }
  return runs;
}

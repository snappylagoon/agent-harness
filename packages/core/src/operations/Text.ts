/** The first sentence of a text, capped at `limit` characters (used for title and trace previews). */
export const FIRST_SENTENCE = "first_sentence";

export function firstSentence(text: string, limit: number = 80): string {
  const line = text
    .split(/\r?\n/)
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate) ?? "";
  const first = (line.split(/(?<=[.!?])\s/, 1)[0] ?? "").trim().replace(/\.+$/, "").trim();
  if (first.length <= limit) {
    return first;
  }
  const cut = first.slice(0, limit);
  const space = cut.lastIndexOf(" ");
  return `${(space >= 0 ? cut.slice(0, space) : cut).replace(/[,;:\- ]+$/, "")}…`;
}

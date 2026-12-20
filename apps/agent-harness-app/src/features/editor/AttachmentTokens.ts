
const TOKEN = /\[Image #(\d+)\]/g;

export const tokenPattern = (): RegExp => new RegExp(TOKEN.source, "g");

export type Token = { readonly from: number; readonly to: number; readonly number: number };

export const tokenText = (number: number): string => `[Image #${number}]`;

export function findTokens(text: string): readonly Token[] {
  return [...text.matchAll(tokenPattern())].map((match) => ({ from: match.index, to: match.index + match[0].length, number: Number(match[1]) }));
}

export const attachmentIndexOf = (number: number, count: number): number | null => (number >= 1 && number <= count ? number - 1 : null);

export type Insertion = {  readonly insert: string;  readonly caret: number };

export function tokenInsertion(text: string, from: number, to: number, numbers: readonly number[]): Insertion {
  const before = text.slice(0, from);
  const after = text.slice(to);
  const lead = before !== "" && !/\s$/.test(before) ? " " : "";
  const trail = /^\s/.test(after) ? "" : " ";
  const insert = lead + numbers.map(tokenText).join(" ") + trail;
  return { insert, caret: from + insert.length };
}

export function renumber(text: string, removed: readonly number[]): string {
  return text.replace(tokenPattern(), (token, digits: string) => {
    const number = Number(digits);
    const shift = removed.filter((gone) => gone < number).length;
    return shift === 0 ? token : tokenText(number - shift);
  });
}

export function removeAttachmentToken(text: string, number: number): string {
  const one = new RegExp(`( ?)${tokenText(number).replace(/[[\]]/g, "\\$&")}( ?)`, "g");
  return renumber(text.replace(one, (_token, lead: string, trail: string) => (lead !== "" && trail !== "" ? " " : "")), [number]);
}

export function deletedTokens(previous: string, next: string): readonly number[] {
  const kept = new Set(findTokens(next).map((token) => token.number));
  return [...new Set(findTokens(previous).map((token) => token.number))].filter((number) => !kept.has(number)).sort((a, b) => a - b);
}

export type Reconciled = { readonly text: string;  readonly removed: readonly number[] };

export function reconcileEdit(previous: string, next: string, count: number): Reconciled {
  const gone = deletedTokens(previous, next).filter((number) => attachmentIndexOf(number, count) !== null);
  return gone.length === 0 ? { text: next, removed: [] } : { text: renumber(next, gone), removed: gone.map((number) => number - 1) };
}

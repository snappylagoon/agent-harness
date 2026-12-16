// The attachment tokens of the message box, pure. An attachment that sits in the text is a token `[Image #N]` of the document itself: N is its number in the
// attachment row (1 based, the number the thumbnail shows). The text keeps the token as plain characters, so a copy, a draft and the sent message carry it.

const TOKEN = /\[Image #(\d+)\]/g;

/** The pattern of one token (global; a new object for each caller, so no `lastIndex` is shared). */
export const tokenPattern = (): RegExp => new RegExp(TOKEN.source, "g");

export type Token = { readonly from: number; readonly to: number; readonly number: number };

export const tokenText = (number: number): string => `[Image #${number}]`;

/** Every token of the text, in order. */
export function findTokens(text: string): readonly Token[] {
  return [...text.matchAll(tokenPattern())].map((match) => ({ from: match.index, to: match.index + match[0].length, number: Number(match[1]) }));
}

/** The attachment (index into the row) a token number stands for, or null when the row has no such attachment. */
export const attachmentIndexOf = (number: number, count: number): number | null => (number >= 1 && number <= count ? number - 1 : null);

export type Insertion = { /** What replaces `[from, to)`. */ readonly insert: string; /** Where the caret goes, in the new text. */ readonly caret: number };

/** The tokens of the numbers, put at `[from, to)`: a space before and after them unless a space (or the edge of the text) is already there. */
export function tokenInsertion(text: string, from: number, to: number, numbers: readonly number[]): Insertion {
  const before = text.slice(0, from);
  const after = text.slice(to);
  const lead = before !== "" && !/\s$/.test(before) ? " " : "";
  const trail = /^\s/.test(after) ? "" : " ";
  const insert = lead + numbers.map(tokenText).join(" ") + trail;
  return { insert, caret: from + insert.length };
}

/** The numbers after attachments `removed` left the row: every token above a removed number moves down by the removed numbers below it. */
export function renumber(text: string, removed: readonly number[]): string {
  return text.replace(tokenPattern(), (token, digits: string) => {
    const number = Number(digits);
    const shift = removed.filter((gone) => gone < number).length;
    return shift === 0 ? token : tokenText(number - shift);
  });
}

/** The text without the token of attachment `number` (one of the spaces around it goes too), the others renumbered. */
export function removeAttachmentToken(text: string, number: number): string {
  const one = new RegExp(`( ?)${tokenText(number).replace(/[[\]]/g, "\\$&")}( ?)`, "g");
  return renumber(text.replace(one, (_token, lead: string, trail: string) => (lead !== "" && trail !== "" ? " " : "")), [number]);
}

/** The numbers of the tokens that were in `previous` and are not in `next`: the person deleted them. */
export function deletedTokens(previous: string, next: string): readonly number[] {
  const kept = new Set(findTokens(next).map((token) => token.number));
  return [...new Set(findTokens(previous).map((token) => token.number))].filter((number) => !kept.has(number)).sort((a, b) => a - b);
}

export type Reconciled = { readonly text: string; /** Row positions (0 based) of the attachments that go with their tokens. */ readonly removed: readonly number[] };

/**
 * A person edited the text, from `previous` to `next`, with `count` attachments in the row. A token that is gone takes its attachment with it
 * (a token no attachment stands for is only text); the tokens that are left are renumbered. Without a deleted token the text is returned as it is.
 */
export function reconcileEdit(previous: string, next: string, count: number): Reconciled {
  const gone = deletedTokens(previous, next).filter((number) => attachmentIndexOf(number, count) !== null);
  return gone.length === 0 ? { text: next, removed: [] } : { text: renumber(next, gone), removed: gone.map((number) => number - 1) };
}

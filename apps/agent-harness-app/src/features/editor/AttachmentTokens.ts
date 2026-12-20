
const TOKEN = /\[Image #(\d+)\]/g;

export const tokenPattern = (): RegExp => new RegExp(TOKEN.source, "g");

export const tokenText = (number: number): string => `[Image #${number}]`;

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

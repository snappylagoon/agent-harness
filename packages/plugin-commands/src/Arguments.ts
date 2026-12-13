import { assertNever } from "@agent-harness/core";
import { CommandArgumentType, CommandKind } from "@agent-harness/kernel";
import type { CommandValues, ICommandArgument, ICommandEntry } from "@agent-harness/kernel";

/**
 * The arguments of a command line, parsed against the command's declaration (docs/COMMANDS.md, "Arguments").
 *
 * - Positional words fill the declared arguments in order; `name=value` fills a declared argument by name (`value` may be quoted).
 * - A word may be quoted (`"two words"`, `'two words'`); a quote only starts a word, so an apostrophe inside one stays text.
 * - The LAST declared argument, when it is a string, takes the rest of the line (`/rename My new title`).
 * - The result is a union: parsed values, or every problem found, each with the hint to show.
 */

/** What is wrong with one argument. */
export const ArgumentProblemKind = {
  Missing: "missing",
  Unexpected: "unexpected",
  Unknown: "unknown",
  NotANumber: "not_a_number",
  NotABoolean: "not_a_boolean",
  NotAChoice: "not_a_choice",
  NotAScalar: "not_a_scalar",
  UnterminatedQuote: "unterminated_quote",
} as const;
export type ArgumentProblemKind = (typeof ArgumentProblemKind)[keyof typeof ArgumentProblemKind];

export type ArgumentProblem =
  | { readonly kind: typeof ArgumentProblemKind.Missing; readonly argument: string; readonly hint: string }
  | { readonly kind: typeof ArgumentProblemKind.Unexpected; readonly text: string; readonly hint: string }
  | { readonly kind: typeof ArgumentProblemKind.Unknown; readonly argument: string; readonly hint: string }
  | { readonly kind: typeof ArgumentProblemKind.NotANumber; readonly argument: string; readonly value: string }
  | { readonly kind: typeof ArgumentProblemKind.NotABoolean; readonly argument: string; readonly value: string }
  | { readonly kind: typeof ArgumentProblemKind.NotAChoice; readonly argument: string; readonly value: string; readonly choices: readonly string[] }
  | { readonly kind: typeof ArgumentProblemKind.NotAScalar; readonly argument: string }
  | { readonly kind: typeof ArgumentProblemKind.UnterminatedQuote; readonly text: string };

/** The result of parsing: the state of the arguments of one command line. */
export const ParsedKind = { Parsed: "parsed", Invalid: "invalid" } as const;

export type ParsedArguments =
  | {
      readonly kind: typeof ParsedKind.Parsed;
      readonly values: CommandValues;
      /** The text after the name, as typed (`$ARGUMENTS`). */
      readonly raw: string;
      /** The words, unquoted (`$1` to `$9`). */
      readonly words: readonly string[];
    }
  | { readonly kind: typeof ParsedKind.Invalid; readonly problems: readonly ArgumentProblem[] };

/** The one-line form of the arguments: the entry's `argumentHint`, else `<required> [optional]` from the declaration. */
export function argumentHint(entry: Pick<ICommandEntry, "argumentHint" | "arguments">): string {
  if (entry.argumentHint !== undefined) {
    return entry.argumentHint;
  }
  return (entry.arguments ?? []).map((one) => (one.required ? `<${one.name}>` : `[${one.name}]`)).join(" ");
}

type Word = { readonly key: string | null; readonly text: string; readonly start: number; readonly end: number };

const KEY = /^([a-z][a-z0-9_-]*)=/;

/** Split a line into words; a word may start with `key=`. The second member is the text of an unterminated quote, when there is one. */
function wordsOf(raw: string): { readonly words: readonly Word[]; readonly unterminated: string | null } {
  const words: Word[] = [];
  let i = 0;
  while (i < raw.length) {
    if (/\s/.test(raw[i]!)) {
      i += 1;
      continue;
    }
    const start = i;
    const keyed = KEY.exec(raw.slice(i));
    const key = keyed === null ? null : keyed[1]!;
    i += keyed === null ? 0 : keyed[0].length;
    let text = "";
    const opener = raw[i];
    if (opener === '"' || opener === "'") {
      i += 1;
      let closed = false;
      while (i < raw.length) {
        const c = raw[i]!;
        if (opener === '"' && c === "\\" && i + 1 < raw.length) {
          text += raw[i + 1]!;
          i += 2;
        } else if (c === opener) {
          closed = true;
          i += 1;
          break;
        } else {
          text += c;
          i += 1;
        }
      }
      if (!closed) {
        return { words, unterminated: raw.slice(start) };
      }
    }
    while (i < raw.length && !/\s/.test(raw[i]!)) {
      text += raw[i]!;
      i += 1;
    }
    words.push({ key, text, start, end: i });
  }
  return { words, unterminated: null };
}

const TRUE_WORDS = ["true", "yes", "on", "1"];
const FALSE_WORDS = ["false", "no", "off", "0"];

/** One value of the declared type: the value, or what is wrong with it. */
function coerced(argument: ICommandArgument, text: string): string | number | boolean | ArgumentProblem {
  const type = argument.type;
  switch (type) {
    case CommandArgumentType.Number: {
      const number = Number(text);
      return text.trim() !== "" && Number.isFinite(number) ? number : { kind: ArgumentProblemKind.NotANumber, argument: argument.name, value: text };
    }
    case CommandArgumentType.Boolean: {
      const word = text.toLowerCase();
      if (TRUE_WORDS.includes(word)) {
        return true;
      }
      return FALSE_WORDS.includes(word) ? false : { kind: ArgumentProblemKind.NotABoolean, argument: argument.name, value: text };
    }
    case CommandArgumentType.Enum: {
      const choices = argument.choices ?? [];
      const found = choices.find((choice) => choice.toLowerCase() === text.toLowerCase());
      return found ?? { kind: ArgumentProblemKind.NotAChoice, argument: argument.name, value: text, choices };
    }
    case CommandArgumentType.String:
    case CommandArgumentType.Session:
    case CommandArgumentType.File:
      return text;
    default:
      return assertNever(type, "command argument type");
  }
}

const isProblem = (value: string | number | boolean | ArgumentProblem): value is ArgumentProblem => typeof value === "object";

/** Parse the text after `/name` against the entry's declared arguments. */
export function parseArguments(entry: Pick<ICommandEntry, "argumentHint" | "arguments" | "kind">, raw: string): ParsedArguments {
  const text = raw.trim();
  const declared = entry.arguments ?? [];
  const hint = argumentHint(entry);
  const { words, unterminated } = wordsOf(text);
  if (unterminated !== null) {
    return { kind: ParsedKind.Invalid, problems: [{ kind: ArgumentProblemKind.UnterminatedQuote, text: unterminated }] };
  }
  const names = new Set(declared.map((one) => one.name));
  const named = new Map<string, string>();
  const positional: Word[] = [];
  for (const word of words) {
    if (word.key !== null && names.has(word.key)) {
      named.set(word.key, word.text);
    } else {
      // a `key=` that names no argument is ordinary text: the word as it was typed
      positional.push(word.key === null ? word : { ...word, key: null, text: text.slice(word.start, word.end) });
    }
  }
  const problems: ArgumentProblem[] = [];
  const values: Record<string, string | number | boolean> = {};
  let next = 0;
  const last = declared[declared.length - 1];
  for (const argument of declared) {
    let given: string | undefined = named.get(argument.name);
    if (given === undefined && next < positional.length) {
      const takesRest = argument === last && argument.type === CommandArgumentType.String;
      if (takesRest) {
        const rest = positional.slice(next);
        given = rest.length === 1 ? rest[0]!.text : text.slice(rest[0]!.start).trim();
        next = positional.length;
      } else {
        given = positional[next]!.text;
        next += 1;
      }
    }
    if (given === undefined) {
      if (argument.required) {
        problems.push({ kind: ArgumentProblemKind.Missing, argument: argument.name, hint });
      }
      continue;
    }
    const value = coerced(argument, given);
    if (isProblem(value)) {
      problems.push(value);
    } else {
      values[argument.name] = value;
    }
  }
  // a command with no declaration takes free text only when it is a prompt (it goes to `$ARGUMENTS`)
  const freeText = declared.length === 0 && entry.kind === CommandKind.Prompt;
  if (next < positional.length && !freeText) {
    problems.push({ kind: ArgumentProblemKind.Unexpected, text: text.slice(positional[next]!.start).trim(), hint });
  }
  if (problems.length > 0) {
    return { kind: ParsedKind.Invalid, problems };
  }
  return { kind: ParsedKind.Parsed, values, raw: text, words: words.map((word) => word.text) };
}

/** Arguments given as an object (`commands.run` with `arguments: { title: "x" }`), validated like the text form. */
export function parseArgumentObject(entry: Pick<ICommandEntry, "argumentHint" | "arguments" | "kind">, given: Readonly<Record<string, unknown>>): ParsedArguments {
  const declared = entry.arguments ?? [];
  const hint = argumentHint(entry);
  const problems: ArgumentProblem[] = [];
  const values: Record<string, string | number | boolean> = {};
  for (const key of Object.keys(given)) {
    if (!declared.some((one) => one.name === key)) {
      problems.push({ kind: ArgumentProblemKind.Unknown, argument: key, hint });
    }
  }
  for (const argument of declared) {
    const one = given[argument.name];
    if (one === undefined || one === null) {
      if (argument.required) {
        problems.push({ kind: ArgumentProblemKind.Missing, argument: argument.name, hint });
      }
      continue;
    }
    if (typeof one !== "string" && typeof one !== "number" && typeof one !== "boolean") {
      problems.push({ kind: ArgumentProblemKind.NotAScalar, argument: argument.name });
      continue;
    }
    const value = coerced(argument, String(one));
    if (isProblem(value)) {
      problems.push(value);
    } else {
      values[argument.name] = value;
    }
  }
  if (problems.length > 0) {
    return { kind: ParsedKind.Invalid, problems };
  }
  const words = declared.flatMap((argument) => (values[argument.name] === undefined ? [] : [String(values[argument.name])]));
  return { kind: ParsedKind.Parsed, values, raw: words.join(" "), words };
}

/** A person's sentence for one problem. */
export function describeProblem(problem: ArgumentProblem): string {
  switch (problem.kind) {
    case ArgumentProblemKind.Missing:
      return `${problem.argument} is required${problem.hint === "" ? "" : ` (usage: ${problem.hint})`}`;
    case ArgumentProblemKind.Unexpected:
      return `unexpected "${problem.text}"${problem.hint === "" ? ": this command takes no arguments" : ` (usage: ${problem.hint})`}`;
    case ArgumentProblemKind.Unknown:
      return `${problem.argument} is not an argument of this command${problem.hint === "" ? "" : ` (usage: ${problem.hint})`}`;
    case ArgumentProblemKind.NotANumber:
      return `${problem.argument} must be a number, not "${problem.value}"`;
    case ArgumentProblemKind.NotABoolean:
      return `${problem.argument} must be true or false, not "${problem.value}"`;
    case ArgumentProblemKind.NotAChoice:
      return `${problem.argument} must be one of ${problem.choices.join(", ")}, not "${problem.value}"`;
    case ArgumentProblemKind.NotAScalar:
      return `${problem.argument} must be a string, number or boolean`;
    case ArgumentProblemKind.UnterminatedQuote:
      return `a quote is not closed in: ${problem.text}`;
    default:
      return assertNever(problem, "argument problem");
  }
}

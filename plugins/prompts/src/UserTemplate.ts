import type { CommandValues, ICommandArgument, IUserPromptEntry } from "@agent-harness/plugin-sdk";

export function userPromptArgumentHint(entry: Pick<IUserPromptEntry, "argumentHint" | "arguments">): string {
  if (entry.argumentHint !== undefined) {
    return entry.argumentHint;
  }
  return (entry.arguments ?? []).map((one) => (one.required ? `<${one.name}>` : `[${one.name}]`)).join(" ");
}

type Word = { readonly key: string | null; readonly text: string; readonly start: number; readonly end: number };

const KEY = /^([a-z][a-z0-9_-]*)=/i;

function splitWords(raw: string): readonly Word[] {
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
      while (i < raw.length) {
        const c = raw[i]!;
        if (opener === '"' && c === "\\" && i + 1 < raw.length) {
          text += raw[i + 1]!;
          i += 2;
        } else if (c === opener) {
          i += 1;
          break;
        } else {
          text += c;
          i += 1;
        }
      }
    }
    while (i < raw.length && !/\s/.test(raw[i]!)) {
      text += raw[i]!;
      i += 1;
    }
    words.push({ key, text, start, end: i });
  }
  return words;
}

export function expandTemplate(
  template: string,
  input: { readonly raw: string; readonly words: readonly string[]; readonly values: CommandValues; readonly declared: readonly string[] },
): string {
  return template.replace(/\$(\$|ARGUMENTS|[1-9]|[A-Za-z_][A-Za-z0-9_]*)/g, (whole, token: string) => {
    if (token === "$") {
      return "$";
    }
    if (token === "ARGUMENTS") {
      return input.raw;
    }
    if (/^[1-9]$/.test(token)) {
      return input.words[Number(token) - 1] ?? "";
    }
    if (!input.declared.includes(token)) {
      return whole;
    }
    const value = input.values[token];
    return value === undefined ? "" : String(value);
  });
}

export function expandUserPrompt(
  entry: Pick<IUserPromptEntry, "template" | "arguments">,
  rawArguments: string,
): { readonly text: string; readonly argumentKeys: readonly string[] } {
  const text = rawArguments.trim();
  const declared: readonly ICommandArgument[] = entry.arguments ?? [];
  const words = splitWords(text);
  const declaredNames = new Set(declared.map((one) => one.name));
  const named = new Map<string, string>();
  const positional: Word[] = [];
  for (const word of words) {
    if (word.key !== null && declaredNames.has(word.key)) {
      named.set(word.key, word.text);
    } else {
      positional.push(word.key === null ? word : { ...word, key: null, text: text.slice(word.start, word.end) });
    }
  }
  const values: Record<string, string> = {};
  let next = 0;
  const last = declared[declared.length - 1];
  for (const argument of declared) {
    let given = named.get(argument.name);
    if (given === undefined && next < positional.length) {
      if (argument === last && argument.type === "string") {
        const rest = positional.slice(next);
        given = rest.length === 1 ? rest[0]!.text : text.slice(rest[0]!.start).trim();
        next = positional.length;
      } else {
        given = positional[next]!.text;
        next += 1;
      }
    }
    if (given !== undefined) {
      values[argument.name] = given;
    }
  }
  return {
    text: expandTemplate(entry.template, {
      raw: text,
      words: words.map((word) => word.text),
      values,
      declared: declared.map((one) => one.name),
    }),
    argumentKeys: Object.keys(values),
  };
}

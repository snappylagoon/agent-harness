import type { CommandValues } from "@agent-harness/kernel";

/**
 * Expand the template of a prompt command (docs/COMMANDS.md, "Templates"): `$ARGUMENTS` is the text after the name as typed, `$1` to
 * `$9` are its words (unquoted), `$name` is a declared argument, `$$` is a dollar sign. One pass: what a value contains is never
 * expanded again, so an argument cannot smuggle a placeholder in. A `$word` that is no argument stays as written.
 */
export function expandTemplate(template: string, input: { readonly raw: string; readonly words: readonly string[]; readonly values: CommandValues; readonly declared: readonly string[] }): string {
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

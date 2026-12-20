import type { CommandValues } from "@agent-harness/kernel";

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

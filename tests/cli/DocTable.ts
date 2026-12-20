import type { Command } from "@agent-harness/cli";


export const START = "<!-- commands-table:start -->";
export const END = "<!-- commands-table:end -->";

const cell = (text: string): string => text.replaceAll("|", "\\|").replaceAll("\n", " ").trim();

export const commandLabel = (command: Command): string => `${command.path.join(" ")}${command.usage.trim() === "" ? "" : ` ${command.usage.trim()}`}`;

export function renderTable(table: readonly Command[]): string {
  return ["| Command | Does |", "|---|---|", ...table.map((command) => `| \`${cell(commandLabel(command))}\` | ${cell(command.summary)} |`)].join("\n");
}

export function tableBlock(doc: string): string | null {
  const start = doc.indexOf(START);
  const end = doc.indexOf(END);
  return start === -1 || end === -1 || end < start ? null : doc.slice(start + START.length, end).trim();
}

export function labelsOf(block: string): string[] {
  return block
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .map((line) => /^\| `((?:[^`\\]|\\.)*)` \|/.exec(line)?.[1]?.replaceAll("\\|", "|") ?? line);
}

export function withTable(doc: string, table: readonly Command[]): string {
  const start = doc.indexOf(START);
  const end = doc.indexOf(END);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`docs/CLI.md needs ${START} and ${END}`);
  }
  return `${doc.slice(0, start + START.length)}\n\n${renderTable(table)}\n\n${doc.slice(end)}`;
}

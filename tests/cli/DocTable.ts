import type { Command } from "@agent-harness/cli";

// The Commands table of docs/CLI.md is generated from the command table (Table.ts in the CLI sources), between two marker comments.
// `bun scripts/CliDocTable.ts --write` regenerates it; tests/cli/Docs.test.ts fails when the document drifts.

export const START = "<!-- commands-table:start -->";
export const END = "<!-- commands-table:end -->";

const cell = (text: string): string => text.replaceAll("|", "\\|").replaceAll("\n", " ").trim();

/** The first column: the words and the usage as `--help` shows them. */
export const commandLabel = (command: Command): string => `${command.path.join(" ")}${command.usage.trim() === "" ? "" : ` ${command.usage.trim()}`}`;

/** The table as markdown (header, one row per command in table order). */
export function renderTable(table: readonly Command[]): string {
  return ["| Command | Does |", "|---|---|", ...table.map((command) => `| \`${cell(commandLabel(command))}\` | ${cell(command.summary)} |`)].join("\n");
}

/** The text between the markers (trimmed), or null when a marker is missing. */
export function tableBlock(doc: string): string | null {
  const start = doc.indexOf(START);
  const end = doc.indexOf(END);
  return start === -1 || end === -1 || end < start ? null : doc.slice(start + START.length, end).trim();
}

/** The first-column labels of the table rows in `block`, without the backticks. */
export function labelsOf(block: string): string[] {
  return block
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .map((line) => /^\| `((?:[^`\\]|\\.)*)` \|/.exec(line)?.[1]?.replaceAll("\\|", "|") ?? line);
}

/** `doc` with the generated table between the markers. */
export function withTable(doc: string, table: readonly Command[]): string {
  const start = doc.indexOf(START);
  const end = doc.indexOf(END);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`docs/CLI.md needs ${START} and ${END}`);
  }
  return `${doc.slice(0, start + START.length)}\n\n${renderTable(table)}\n\n${doc.slice(end)}`;
}

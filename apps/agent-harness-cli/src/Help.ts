import type { FlagSpec } from "./Args";
import { GLOBAL_FLAGS } from "./Command";
import type { Command } from "./Command";
import { PATH_ALIASES } from "./Table";
import { VERSION } from "./Version";

const flagLine = (spec: FlagSpec): readonly [string, string] => [
  `${spec.short === undefined ? "    " : `-${spec.short}, `}--${spec.name}${spec.kind === "boolean" ? "" : ` ${spec.value ?? "<value>"}`}`,
  spec.description,
];

function flagTable(specs: readonly FlagSpec[]): string {
  const lines = specs.map(flagLine);
  const width = Math.max(...lines.map(([left]) => left.length));
  return lines.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`).join("\n");
}

/** `--help` of one command, from its row of the table. */
export function commandHelp(command: Command): string {
  const name = command.path.join(" ");
  const parts = [`agha ${name}${command.usage === "" ? "" : ` ${command.usage}`}`, "", command.summary];
  if (command.flags.length > 0) {
    parts.push("", "Flags:", flagTable(command.flags));
  }
  if (!command.raw) {
    parts.push("", "Global flags:", flagTable(GLOBAL_FLAGS));
  }
  if (command.examples !== undefined) {
    parts.push("", "Examples:", ...command.examples.map((example) => `  ${example}`));
  }
  return parts.join("\n");
}

const label = (c: Command): string => `${c.path.join(" ")}${c.usage === "" ? "" : ` ${c.usage}`}`;

const aliasLine = `Aliases: ${Object.entries(PATH_ALIASES).map(([alias, word]) => `${alias} = ${word}`).join(", ")} (agha sessions list is agha sessions ls)`;

/** `agha <group>`: the commands under a path prefix, with their summaries. */
export function groupHelp(name: string, commands: readonly Command[]): string {
  const width = Math.max(...commands.map((c) => label(c).length));
  return [`agha ${name}: ${commands.length} commands`, "", ...commands.map((c) => `  ${label(c).padEnd(width)}  ${c.summary}`), "", aliasLine, `\`agha ${name} <command> --help\` shows one command.`].join("\n");
}

/** `agha --help`: every command with its summary, under a heading per first word (single commands under General). */
export function topHelp(table: readonly Command[]): string {
  const width = Math.max(...table.map((c) => label(c).length));
  const groups = new Map<string, Command[]>();
  for (const command of table) {
    groups.set(command.path[0]!, [...(groups.get(command.path[0]!) ?? []), command]);
  }
  const single = (g: readonly Command[]): boolean => g.length === 1 && g[0]!.path.length === 1;
  const general = [...groups.values()].filter(single).flat();
  const sections = [
    ...(general.length === 0 ? [] : [["General", general] as const]),
    ...[...groups].filter(([, g]) => !single(g)).map(([name, g]) => [name[0]!.toUpperCase() + name.slice(1), g] as const),
  ];
  return [
    `agha ${VERSION}: the agent-harness command line (also installed as agent-harness)`,
    "",
    "Usage: agha <command> [arguments] [flags]",
    "",
    ...sections.flatMap(([heading, commands]) => [`${heading}:`, ...commands.map((c) => `  ${label(c).padEnd(width)}  ${c.summary}`), ""]),
    aliasLine,
    "",
    "Global flags:",
    flagTable(GLOBAL_FLAGS),
    "",
    "Connection: --url and --token (or AGENT_HARNESS_URL and AGENT_HARNESS_TOKEN), a profile of the config file (agha profile set),",
    "or --local --plugins <file> to run the host in this process. Exit codes: 0 ok, 1 failure, 2 usage, 3 no connection, 4 auth,",
    "5 not found, 6 refused, 7 invalid input, 8 unsupported, 9 turn did not end in a final answer, 130 interrupted.",
    "`agha <command> --help` or `agha help <command>` shows one command; `agha <group>` lists a group; `agha --version` prints the version;",
    "`agha completion bash|zsh|fish|pwsh` prints a completion script.",
  ].join("\n");
}

import { UsageError } from "./Args";
import { GLOBAL_FLAGS } from "./Command";
import type { Command } from "./Command";

export const SHELLS = ["bash", "zsh", "fish", "pwsh"] as const;
export type Shell = (typeof SHELLS)[number];

/** For each prefix of a command path, what may come next: sub-words, and at a command its flags. Longest prefix first. */
export function completionEntries(table: readonly Command[]): { readonly key: string; readonly words: readonly string[] }[] {
  const global = GLOBAL_FLAGS.map((f) => `--${f.name}`);
  const keys = new Set<string>([""]);
  for (const command of table) {
    command.path.forEach((_, i) => keys.add(command.path.slice(0, i + 1).join(" ")));
  }
  return [...keys]
    .map((key) => {
      const next = new Set<string>();
      for (const command of table) {
        const path = command.path.join(" ");
        if (key === "" ? true : path.startsWith(`${key} `)) {
          const rest = key === "" ? command.path : command.path.slice(key.split(" ").length);
          if (rest.length > 0) {
            next.add(rest[0]!);
          }
        }
      }
      const exact = table.find((command) => command.path.join(" ") === key);
      const flags = exact === undefined ? [] : [...exact.flags.map((f) => `--${f.name}`), ...global];
      return { key, words: [...next, ...flags] };
    })
    .sort((a, b) => b.key.length - a.key.length);
}

function bash(table: readonly Command[]): string {
  const cases = completionEntries(table)
    .filter((entry) => entry.key !== "")
    .map((entry) => `    "${entry.key}"*) opts="${entry.words.join(" ")}" ;;`);
  const top = completionEntries(table).find((entry) => entry.key === "")!;
  return `_agha_complete() {
  local cur="\${COMP_WORDS[COMP_CWORD]}" key="" i opts
  for ((i = 1; i < COMP_CWORD; i++)); do
    case "\${COMP_WORDS[i]}" in -*) ;; *) key="$key \${COMP_WORDS[i]}" ;; esac
  done
  key="\${key# }"
  case "$key" in
${cases.join("\n")}
    *) opts="${top.words.join(" ")} ${GLOBAL_FLAGS.map((f) => `--${f.name}`).join(" ")}" ;;
  esac
  COMPREPLY=($(compgen -W "$opts" -- "$cur"))
}
complete -F _agha_complete agha agent-harness
`;
}

function zsh(table: readonly Command[]): string {
  return `autoload -U +X compinit && compinit
autoload -U +X bashcompinit && bashcompinit
${bash(table)}`;
}

function fish(table: readonly Command[]): string {
  const quote = (word: string): string => `'${word}'`;
  const lines = completionEntries(table).flatMap((entry) =>
    ["agha", "agent-harness"].map((name) => `complete -c ${name} -f -n ${quote(`test (__agha_words | string collect) = ${quote(entry.key)}`)} -a ${quote(entry.words.join(" "))}`),
  );
  return `function __agha_words
  set -l words (commandline -opc)[2..-1]
  set -l keep
  for word in $words
    string match -q -- '-*' $word; or set keep $keep $word
  end
  string join ' ' $keep
end
${lines.join("\n")}
`;
}

function pwsh(table: readonly Command[]): string {
  const entries = completionEntries(table);
  const rows = entries.map((entry) => `  '${entry.key}' = @(${entry.words.map((w) => `'${w}'`).join(", ")})`);
  return `Register-ArgumentCompleter -Native -CommandName agha, agent-harness -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  $table = [ordered]@{
${rows.join("\n")}
  }
  $words = @($commandAst.CommandElements | Select-Object -Skip 1 | ForEach-Object { $_.ToString() } | Where-Object { $_ -notlike '-*' })
  if ($wordToComplete -ne '' -and $words.Count -gt 0) { $words = @($words | Select-Object -SkipLast 1) }
  $key = ($words -join ' ')
  $match = $null
  foreach ($k in $table.Keys) {
    if ($k -ne '' -and ($key -eq $k -or $key.StartsWith($k + ' '))) { $match = $k; break }
  }
  if ($null -eq $match) { $match = '' }
  $table[$match] | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {
    [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
  }
}
`;
}

export function completionScript(shell: string, table: readonly Command[]): string {
  switch (shell) {
    case "bash":
      return bash(table);
    case "zsh":
      return zsh(table);
    case "fish":
      return fish(table);
    case "pwsh":
    case "powershell":
      return pwsh(table);
    default:
      throw new UsageError(`unknown shell ${shell}; one of ${SHELLS.join(", ")}`);
  }
}

const completion: Command = {
  path: ["completion"],
  summary: "Print a shell completion script: bash, zsh, fish or pwsh",
  usage: "<bash|zsh|fish|pwsh>",
  min: 1,
  max: 1,
  flags: [],
  client: false,
  examples: ['eval "$(agha completion bash)"', "agha completion fish | source", "agha completion pwsh | Out-String | Invoke-Expression"],
  async run(ctx) {
    const { COMMANDS } = await import("./Table");
    ctx.io.stdout(completionScript(ctx.args[0]!, COMMANDS));
  },
};

const help: Command = {
  path: ["help"],
  summary: "Show help for a command: agha help sessions ls",
  usage: "[command...]",
  min: 0,
  max: Infinity,
  flags: [],
  client: false,
  async run(ctx) {
    const { COMMANDS, findCommand, findGroup, resolveAliases } = await import("./Table");
    const { commandHelp, groupHelp, topHelp } = await import("./Help");
    const words = resolveAliases(ctx.args, new Set(), COMMANDS);
    const command = ctx.args.length === 0 ? null : findCommand(words, new Set(), COMMANDS);
    const group = command === null && ctx.args.length > 0 ? findGroup(words, new Set(), COMMANDS) : null;
    ctx.io.stdout(`${command !== null ? commandHelp(command) : group !== null ? groupHelp(group.name, group.commands) : topHelp(COMMANDS)}\n`);
  },
};

export const COMPLETION_COMMANDS: readonly Command[] = [completion, help];

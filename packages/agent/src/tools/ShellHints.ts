import type { ShellKind, ShellSpec } from "./Shell";

/**
 * What the model is told besides a shell's raw error text, so the next call is not the same mistake: a line after the output of a command that failed in a
 * known way (a dialect error of the shell, a program that is not installed), and the text of a refused or unstartable call. Pure functions of the shell, the
 * command and the output: nothing is run. A hint is added only when the output shows the failure, never to a command that worked.
 */

const POWERSHELL: ReadonlySet<ShellKind> = new Set(["pwsh", "powershell"]);

/** Programs a model reaches for that a machine may lack, and what to use in the shell's place. */
const ALTERNATIVES: Readonly<Record<string, string>> = {
  rg: "Select-String -Path <glob> -Pattern <regex> (PowerShell), `git grep -n <regex>` in a repository, or the grep/glob tools if this agent has them",
  grep: "Select-String (PowerShell), `git grep -n <regex>` in a repository, or `findstr /s /i /n <text> <glob>` (cmd)",
  sed: "PowerShell: (Get-Content f) -replace ...; reading a range: Get-Content f | Select-Object -Skip N -First M",
  head: "Select-Object -First N (PowerShell), or Get-Content f -TotalCount N",
  tail: "Select-Object -Last N (PowerShell), or Get-Content f -Tail N",
  wc: "Measure-Object -Line -Word -Character (PowerShell)",
  ls: "Get-ChildItem (PowerShell)",
  cat: "Get-Content (PowerShell)",
  which: "Get-Command (PowerShell) or `where.exe <name>`",
  touch: "New-Item (PowerShell)",
  test: "Test-Path (PowerShell); `test` is a bash program",
};

/** The one line of advice for a failed command, or null when its output shows no failure this knows. */
export function failureHint(shell: ShellSpec, command: string, output: string): string | null {
  const powershell = POWERSHELL.has(shell.kind);
  if (powershell && shell.kind === "powershell" && /token '(?:&&|\|\|)' is not a valid statement separator/i.test(output)) {
    return "Windows PowerShell 5 has no `&&` or `||`: separate commands with `;` (the next one runs even if the first failed; use `if ($?) { ... }` to stop on failure). To work in another folder pass the `workdir` argument or use `Set-Location <path>`; `cd /d` is cmd syntax.";
  }
  if (powershell && /\bcd\s+\/d\b/i.test(command)) {
    return "`cd /d` is cmd syntax: this shell is PowerShell. Pass the `workdir` argument or use `Set-Location <path>`, and separate commands with `;`.";
  }
  if (powershell && /\b(?:dir|ls)\s+\/[a-z]\b/i.test(command) && /cannot find path/i.test(output)) {
    return "`dir /b` and `dir /s` are cmd flags: in PowerShell `dir` is Get-ChildItem. Use `Get-ChildItem -Name`, `-Recurse` and `-Force` (or call `cmd /c \"dir /b\"`).";
  }
  const missing =
    /The term '([^']+)' is not recognized as the name of a cmdlet/i.exec(output) ?? /'([^']+)' is not recognized as an internal or external command/i.exec(output) ?? /(\S+): command not found/i.exec(output);
  if (missing !== null) {
    const name = missing[1] as string;
    const instead = ALTERNATIVES[name.toLowerCase().replace(/\.exe$/, "")];
    return `\`${name}\` is not installed or not on the PATH of this shell (${shell.kind}); do not retry it.${instead === undefined ? "" : ` Use instead: ${instead}.`}`;
  }
  if (powershell && /fatal: unable to resolve revision|ambiguous argument/i.test(output) && /["'][^"']*\|[^"']*["']/.test(command)) {
    return "PowerShell split a quoted argument that holds `|` or `\"`. Put the whole pattern in single quotes ('a|b'), or pass it with `--%`, or use a simpler pattern.";
  }
  return null;
}

/** The text of a command that ran: the output, then the hint when it failed. */
export function withFailureHint(shell: ShellSpec, command: string, text: string, exitCode: number | null): string {
  if (exitCode === 0) {
    return text;
  }
  const hint = failureHint(shell, command, text);
  return hint === null ? text : `${text}\n[hint: ${hint}]`;
}

/** What the model is told when the shell could not be started: an environment fault, so a variant of the command will fail the same way. */
export function shellUnavailableText(shell: ShellSpec, cwd: string, error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  return (
    `the shell could not be started: ${shell.executable} in ${cwd}: ${reason}. This is a fault of the machine or the app's environment, not of the command: ` +
    "retrying it, another command or another folder will fail the same way. Use the file tools (read, list, search) for what you need, and tell the person the shell is unavailable."
  );
}

/** Why a command the `read_only` profile refused was refused, and what would pass. `reason` is the classifier's (`ShellRisk.ts`). */
export function readOnlyRefusal(command: string, reason: string): string {
  const shown = command.length > 160 ? `${command.slice(0, 160)}...` : command;
  const how =
    /not on the read-only list/.test(reason)
      ? "Use a program that only reads: ls/dir, cat/type, head/tail, rg/grep/findstr, git (status, diff, log, show, ls-files, ls-tree, grep, blame), gh (pr/issue view or list), Get-ChildItem, Get-Content, Select-String, Select-Object, Sort-Object, Where-Object. Or use the file tools."
      : /redirection/.test(reason)
        ? "Drop the `>` / `>>` redirection: the output comes back to you. Only `> nul`, `> $null` and `> /dev/null` are allowed."
        : /substitution/.test(reason)
          ? "Drop the `$( )` / backtick substitution and run the inner command as its own call."
          : /keys or credentials/.test(reason)
            ? "It names a place of keys or credentials, which this agent never reads."
            : /option that writes or runs code|option before its subcommand|with arguments/.test(reason)
              ? "Drop that option or argument; `git -C <folder>` and `--no-pager` are fine, `git -c ...` is not."
              : /here-document|quote is not closed|unreadable/.test(reason)
                ? "Rewrite it as a plain command with its quotes closed."
                : "Run something that only reads.";
  return (
    `Refused by the read_only shell profile (this agent may only read; nothing was run). Refused: \`${shown}\`. Reason: ${reason}. ${how} ` +
    "Chains with `;`, `&&` and `|` are allowed when every part reads, and so are `cmd /c \"...\"` and `powershell -Command \"...\"` around reads. Carry on with read commands, or say what you could not do."
  );
}

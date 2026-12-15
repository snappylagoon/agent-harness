import { HIGH_RISK_TOOLS } from "./Permissions";

/**
 * The lists the `bash` tool classifies a command by (`ShellRisk.ts`) and strips its environment by (`Shell.ts`): the one home of
 * every program name, flag and variable pattern that decides whether a command runs unasked, is asked about, or runs with a variable.
 * All names are lower case; a program is compared without its directory and its `.exe`.
 */

/** A variable that is never handed to a command: it may hold a credential. Matched on the whole name, case-blind (Windows names are). */
export const SECRET_ENV_NAMES: readonly RegExp[] = [
  /^AWS_/i,
  /^AZURE_/i,
  /^GCP_/i,
  /^GOOGLE_APPLICATION_CREDENTIALS$/i,
  /^AGENT_HARNESS_/i,
  /^ANTHROPIC_/i,
  /^OPENAI_/i,
  /^OPENROUTER_/i,
  /^GITHUB_/i,
  /^GH_/i,
  /^GITLAB_/i,
  /^NPM_CONFIG_/i,
  /^DATABASE_URL$/i,
  /_TOKEN$/i,
  /_KEY$/i,
  /_SECRET$/i,
  /_PASSWORD$/i,
  /_PASSWD$/i,
  /_PAT$/i,
  /_CREDENTIALS?$/i,
  /^(?:TOKEN|SECRET|PASSWORD|API_KEY)$/i,
  /^SSH_AUTH_SOCK$/i,
];

/** Programs that only read: they run unasked (when no argument names a place of secrets). */
export const SAFE_PROGRAMS: ReadonlySet<string> = new Set([
  "ls", "dir", "cat", "type", "head", "tail", "wc", "pwd", "cd", "echo", "rg", "grep", "egrep", "fgrep", "sort", "uniq", "cut", "diff", "stat", "file", "du", "df",
  "tree", "basename", "dirname", "realpath", "which", "where", "whoami", "hostname", "uname", "date", "true", "false", "findstr", "more",
  // PowerShell
  "get-childitem", "gci", "get-content", "gc", "get-location", "gl", "select-string", "sls", "get-item", "gi", "test-path", "write-output", "write-host", "measure-object",
  "get-date", "get-command", "get-process", "resolve-path", "split-path", "join-path", "get-filehash",
  "set-location", "sl", "push-location", "pushd", "pop-location", "popd", "select-object", "select", "sort-object", "group-object", "format-table", "ft", "format-list", "fl", "format-wide",
  "out-string", "out-host", "out-null", "convertto-json", "convertfrom-json", "get-psdrive", "get-variable", "get-help", "get-member", "get-alias", "get-service", "get-host", "get-childitemproperty", "get-itemproperty", "get-acl",
]);

/** Programs that remove, move, overwrite, reconfigure, reach the network or run other code: always risky. Built from the permission check's lists. */
export const RISKY_PROGRAMS: ReadonlySet<string> = new Set([
  ...[...HIGH_RISK_TOOLS.network, ...HIGH_RISK_TOOLS.destructive].filter((word) => !word.includes(" ")),
  "del", "erase", "rd", "move", "ren", "rename", "format", "diskpart", "su", "doas", "tee", "kill", "taskkill", "icacls", "takeown", "reg", "regedit", "setx", "crontab", "systemctl", "service",
  "curl", "wget", "invoke-webrequest", "iwr", "invoke-restmethod", "irm", "start-bitstransfer", "certutil", "bitsadmin",
  // PowerShell
  "remove-item", "ri", "rm", "rmdir", "move-item", "mi", "rename-item", "rni", "set-content", "sc", "add-content", "ac", "out-file", "clear-content", "set-item", "set-itemproperty", "new-itemproperty", "remove-itemproperty",
  "stop-process", "spps", "start-process", "saps", "invoke-expression", "iex", "invoke-command", "icm", "set-executionpolicy", "set-acl",
  "eval", "exec", "source", ".",
]);

/** Programs that run the text they are given (a shell inside the shell): risky, whatever the text. */
export const SHELL_PROGRAMS: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh", "pwsh", "powershell", "cmd", "wsl", "xargs", "env"]);

/** Package managers and what they do that reaches the network or changes the machine: risky; `--version` alone is read-only. */
export const PACKAGE_MANAGERS: ReadonlySet<string> = new Set(["npm", "npx", "pnpm", "yarn", "bun", "bunx", "pip", "pip3", "pipx", "uv", "cargo", "go", "dotnet", "apt", "apt-get", "brew", "choco", "winget", "scoop", "gem", "composer", "nuget"]);
export const PACKAGE_RISKY_VERBS: ReadonlySet<string> = new Set(["install", "i", "add", "remove", "rm", "uninstall", "publish", "update", "upgrade", "get", "restore", "link", "create", "init", "x", "dlx", "exec"]);

/** What a program given only one of these prints its version and nothing else: read-only. */
export const VERSION_FLAGS: ReadonlySet<string> = new Set(["--version", "-v", "-V", "version"]);
export const VERSION_PROGRAMS: ReadonlySet<string> = new Set([...PACKAGE_MANAGERS, "node", "python", "python3", "git", "tsc", "java", "ruby", "php", "deno", "pwsh", "powershell", "bash"]);

/** `find` options that delete, run or write. */
export const FIND_RISKY_FLAGS: ReadonlySet<string> = new Set(["-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprint0", "-fprintf", "-fls"]);

/** `git` subcommands that only read. */
export const GIT_READ_SUBCOMMANDS: ReadonlySet<string> = new Set(["status", "diff", "log", "show", "branch", "rev-parse", "ls-files", "ls-tree", "cat-file", "rev-list", "merge-base", "show-ref", "for-each-ref", "blame", "describe", "shortlog", "grep", "remote", "tag", "stash"]);
/** The ones among them that read only with no argument or with these flags (`git branch -D x` deletes; `git remote add` changes). */
export const GIT_FLAG_ONLY: Readonly<Record<string, ReadonlySet<string>>> = {
  branch: new Set(["-a", "-r", "-v", "-vv", "--list", "--show-current", "--all", "--remotes", "--verbose", "--merged", "--no-merged", "--contains"]),
  remote: new Set(["-v", "--verbose"]),
  tag: new Set(["-l", "--list"]),
  stash: new Set(["list"]),
};
/** The options of `git branch` that delete, rename or copy a branch. */
export const GIT_BRANCH_CHANGES: RegExp = /^(?:-[dDmMcC]|--delete|--move|--copy|--force|-f)$/;
/** `git` subcommands that rewrite, delete or reach a remote: risky. */
export const GIT_RISKY_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "push", "pull", "fetch", "clone", "reset", "clean", "rebase", "merge", "cherry-pick", "revert", "commit", "am", "apply", "rm", "mv", "restore", "switch", "gc", "prune", "filter-branch", "submodule", "worktree", "config", "update-ref",
]);
/** Arguments that make an otherwise reading git command write or run code. */
export const GIT_RISKY_ARGS: readonly RegExp[] = [/^--output/, /^--ext-diff$/, /^--exec/, /^-c$/];

/** Arguments that make an otherwise reading program write or run code. */
export const UNSAFE_ARGS: Readonly<Record<string, readonly RegExp[]>> = {
  sort: [/^-o/, /^--output/],
  rg: [/^--pre/],
  tail: [/^-f$/, /^-F$/, /^--follow/],
  "start-process": [/.*/],
};

/** Where a redirection may point and still write nothing a person keeps. */
export const DISCARD_TARGETS: RegExp = /^(?:\/dev\/null|\$null|nul)$/i;

/** Programs a pipe into which runs the piped text (`curl x | sh`). */
export const PIPE_SINKS: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "pwsh", "powershell", "cmd", "iex", "invoke-expression", "python", "python3", "node", "perl", "ruby", "source"]);

/** PowerShell filters that take a script block: read-only when no word inside the block is a program that writes or runs code (`scriptBlockVerdict`, `ShellRisk.ts`). */
export const SCRIPT_BLOCK_PROGRAMS: ReadonlySet<string> = new Set(["foreach-object", "%", "foreach", "where-object", "?", "where"]);

/** Words that, inside a script block or a `cmd /c` text, mean it writes or runs code even though no listed program is named (.NET calls, `[io.file]::`). */
export const SCRIPT_DANGER: RegExp = /::|\.(?:delete|kill|start|move|copyto|writeall\w*|setvalue)\s*\(|\bnew-object\b|\badd-type\b|\bset-\w+|\bnew-\w+|\bremove-\w+|\bclear-\w+|\binvoke-\w+/i;

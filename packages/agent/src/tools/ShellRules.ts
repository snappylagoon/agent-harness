import { HIGH_RISK_TOOLS } from "./Permissions";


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

export const GREP_PROGRAMS: ReadonlySet<string> = new Set(["grep", "egrep", "fgrep"]);

export const SAFE_PROGRAMS: ReadonlySet<string> = new Set([
  "ls", "dir", "cat", "type", "head", "tail", "wc", "pwd", "cd", "echo", "rg", ...GREP_PROGRAMS, "sort", "uniq", "cut", "diff", "stat", "file", "du", "df",
  "tree", "basename", "dirname", "realpath", "which", "where", "whoami", "hostname", "uname", "date", "true", "false", "findstr", "more",
  "get-childitem", "gci", "get-content", "gc", "get-location", "gl", "select-string", "sls", "get-item", "gi", "test-path", "write-output", "write-host", "measure-object",
  "get-date", "get-command", "get-process", "resolve-path", "split-path", "join-path", "get-filehash",
  "set-location", "sl", "push-location", "pushd", "pop-location", "popd", "select-object", "select", "sort-object", "group-object", "format-table", "ft", "format-list", "fl", "format-wide",
  "out-string", "out-host", "out-null", "convertto-json", "convertfrom-json", "get-psdrive", "get-variable", "get-help", "get-member", "get-alias", "get-service", "get-host", "get-childitemproperty", "get-itemproperty", "get-acl",
]);

export const RISKY_PROGRAMS: ReadonlySet<string> = new Set([
  ...[...HIGH_RISK_TOOLS.network, ...HIGH_RISK_TOOLS.destructive].filter((word) => !word.includes(" ")),
  "del", "erase", "rd", "move", "ren", "rename", "format", "diskpart", "su", "doas", "tee", "kill", "taskkill", "icacls", "takeown", "reg", "regedit", "setx", "crontab", "systemctl", "service",
  "curl", "wget", "invoke-webrequest", "iwr", "invoke-restmethod", "irm", "start-bitstransfer", "certutil", "bitsadmin",
  "remove-item", "ri", "rm", "rmdir", "move-item", "mi", "rename-item", "rni", "set-content", "sc", "add-content", "ac", "out-file", "clear-content", "set-item", "set-itemproperty", "new-itemproperty", "remove-itemproperty",
  "stop-process", "spps", "start-process", "saps", "invoke-expression", "iex", "invoke-command", "icm", "set-executionpolicy", "set-acl",
  "eval", "exec", "source", ".",
]);

export const SHELL_PROGRAMS: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh", "pwsh", "powershell", "cmd", "wsl", "xargs", "env"]);

export const PACKAGE_MANAGERS: ReadonlySet<string> = new Set(["npm", "npx", "pnpm", "yarn", "bun", "bunx", "pip", "pip3", "pipx", "uv", "cargo", "go", "dotnet", "apt", "apt-get", "brew", "choco", "winget", "scoop", "gem", "composer", "nuget"]);
export const PACKAGE_RISKY_VERBS: ReadonlySet<string> = new Set(["install", "i", "add", "remove", "rm", "uninstall", "publish", "update", "upgrade", "get", "restore", "link", "create", "init", "x", "dlx", "exec"]);

export const VERSION_FLAGS: ReadonlySet<string> = new Set(["--version", "-v", "-V", "version"]);
export const VERSION_PROGRAMS: ReadonlySet<string> = new Set([...PACKAGE_MANAGERS, "node", "python", "python3", "git", "tsc", "java", "ruby", "php", "deno", "pwsh", "powershell", "bash"]);

export const FIND_RISKY_FLAGS: ReadonlySet<string> = new Set(["-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprint0", "-fprintf", "-fls"]);

export const GIT_READ_SUBCOMMANDS: ReadonlySet<string> = new Set(["status", "diff", "log", "show", "branch", "rev-parse", "ls-files", "ls-tree", "cat-file", "rev-list", "merge-base", "show-ref", "for-each-ref", "blame", "describe", "shortlog", "grep", "remote", "tag", "stash"]);
export const GIT_FLAG_ONLY: Readonly<Record<string, ReadonlySet<string>>> = {
  branch: new Set(["-a", "-r", "-v", "-vv", "--list", "--show-current", "--all", "--remotes", "--verbose", "--merged", "--no-merged", "--contains"]),
  remote: new Set(["-v", "--verbose"]),
  tag: new Set(["-l", "--list"]),
  stash: new Set(["list"]),
};
export const GIT_BRANCH_CHANGES: RegExp = /^(?:-[dDmMcC]|--delete|--move|--copy|--force|-f)$/;
export const GIT_RISKY_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "push", "pull", "fetch", "clone", "reset", "clean", "rebase", "merge", "cherry-pick", "revert", "commit", "am", "apply", "rm", "mv", "restore", "switch", "gc", "prune", "filter-branch", "submodule", "worktree", "config", "update-ref",
]);
export const GIT_RISKY_ARGS: readonly RegExp[] = [/^--output/, /^--ext-diff$/, /^--exec/, /^-c$/];

export const UNSAFE_ARGS: Readonly<Record<string, readonly RegExp[]>> = {
  sort: [/^-o/, /^--output/],
  rg: [/^--pre/],
  tail: [/^-f$/, /^-F$/, /^--follow/],
  "start-process": [/.*/],
};

export const DISCARD_TARGETS: RegExp = /^(?:\/dev\/null|\$null|nul)$/i;

export const PIPE_SINKS: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "pwsh", "powershell", "cmd", "iex", "invoke-expression", "python", "python3", "node", "perl", "ruby", "source"]);

export const SCRIPT_BLOCK_PROGRAMS: ReadonlySet<string> = new Set(["foreach-object", "%", "foreach", "where-object", "?", "where"]);

export const SCRIPT_DANGER: RegExp = /::|\.(?:delete|kill|start|move|copyto|writeall\w*|setvalue)\s*\(|\bnew-object\b|\badd-type\b|\bset-\w+|\bnew-\w+|\bremove-\w+|\bclear-\w+|\binvoke-\w+/i;

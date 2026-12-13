/**
 * The vocabularies of terminals on the wire. The contract is browser-safe and imports no other package (the core imports it), so the values
 * are spelled here and `tests/protocol/Terminals.test.ts` keeps them equal to the core's tables (`core/src/Terminals.ts`).
 */

export const TERMINAL_STATUSES = ["running", "exited"] as const;
export const TERMINAL_EVENT_KINDS = ["output", "resized", "exit"] as const;
export const TERMINAL_CHANGES = ["created", "updated", "closed"] as const;
export const TERMINAL_CWD_SOURCES = ["explicit", "session", "project", "default"] as const;
export const TERMINAL_INTENTS = ["claim", "update"] as const;
export const TERMINAL_RESTORES = ["tail", "none"] as const;
export const TERMINAL_SHELL_KINDS = ["bash", "sh", "zsh", "fish", "pwsh", "powershell", "cmd", "git_bash", "wsl"] as const;
export const TERMINAL_OPENERS = ["user", "agent"] as const;

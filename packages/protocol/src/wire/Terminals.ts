
export const TERMINAL_STATUSES = ["running", "exited"] as const;
export const TERMINAL_EVENT_KINDS = ["output", "resized", "exit"] as const;
export const TERMINAL_CHANGES = ["created", "updated", "closed"] as const;
export const TERMINAL_CWD_SOURCES = ["explicit", "session", "project", "default"] as const;
export const TERMINAL_INTENTS = ["claim", "update"] as const;
export const TERMINAL_RESTORES = ["tail", "none"] as const;
export const TERMINAL_SHELL_KINDS = ["bash", "sh", "zsh", "fish", "pwsh", "powershell", "cmd", "git_bash", "wsl"] as const;
export const TERMINAL_OPENERS = ["user", "agent"] as const;

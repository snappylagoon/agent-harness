
export const ACK_EVERY_CHARS = 5_000;
export const MAX_WEBGL_CONTEXTS = 6;
export const ESCAPE_WINDOW_MS = 500;
export const DEFAULT_COLS = 80;
export const DEFAULT_ROWS = 24;
export const REATTACH_FIRST_MS = 250;
export const REATTACH_LONGEST_MS = 10_000;
export const RESIZE_DEBOUNCE_MS = 100;

export const TerminalCommand = { New: "New terminal", NewHere: "New terminal here" } as const;

export const ENDED_NOTE = "Process ended. The last screen is kept.";
export const GONE_NOTE = "This terminal is gone (the host restarted). Respawn opens a new shell in the same folder.";

export const TERMINAL_NOT_FOUND = "terminal_not_found";

export const TERMINAL_OPEN_TOOL = "terminal_open";

export const TerminalWords = { Show: "Show terminal", Closed: "Terminal closed", Agent: "Agent", Share: "Share terminal with agent", Shared: "Shared with agent" } as const;

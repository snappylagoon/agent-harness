// The one home of the terminal pane's fixed numbers and ids. Import them; do not write the literal.

/** Tell the host how many characters were written to the screen about every this many (flow control: `terminals.ack`). */
export const ACK_EVERY_CHARS = 5_000;
/** The most live WebGL contexts at once; a terminal past it draws with the DOM renderer. */
export const MAX_WEBGL_CONTEXTS = 6;
/** A second Escape within this window leaves the terminal (the first one goes to the shell). */
export const ESCAPE_WINDOW_MS = 500;
/** The size a terminal is created with; the pane fits and claims its real size at once. */
export const DEFAULT_COLS = 80;
export const DEFAULT_ROWS = 24;
/** The first wait before a dropped attach is retried (it doubles, up to the longest). */
export const REATTACH_FIRST_MS = 250;
export const REATTACH_LONGEST_MS = 10_000;
/** The wait after the last size change before the new size is sent to the host. */
export const RESIZE_DEBOUNCE_MS = 100;

/** The palette commands of the terminal kind (one home for their labels). */
export const TerminalCommand = { New: "New terminal", NewHere: "New terminal here" } as const;

/** The words of the banner of a terminal whose process ended. */
export const ENDED_NOTE = "Process ended. The last screen is kept.";
export const GONE_NOTE = "This terminal is gone (the host restarted). Respawn opens a new shell in the same folder.";

/** The wire code of a terminal the host does not know (the app does not import the core's `AiErrorCode`; the same string, held by the host's tests). */
export const TERMINAL_NOT_FOUND = "terminal_not_found";

/** The agent tool whose result card carries the "Show terminal" link: `BuiltinTool.TerminalOpen` in packages/agent, which the app does not import (the one app-side copy of the name). */
export const TERMINAL_OPEN_TOOL = "terminal_open";

/** The words of the result card of `terminal_open` and of the pane header. */
export const TerminalWords = { Show: "Show terminal", Closed: "Terminal closed", Agent: "Agent", Share: "Share terminal with agent", Shared: "Shared with agent" } as const;

/**
 * The closed vocabularies and limits of terminals (docs/specs/DOCK_WORKSPACE_PLAN.md, 5.3 and 6), spelled once. A terminal is a shell
 * on a pty that the host runs; the wire is `terminals.*`. The wire value is the string; producers and readers import the tables.
 */

/** Where a new pane goes (`terminal_open` `placement`): the closed list lives in the protocol, next to nothing else, because the app imports it too. */
export { PANE_PLACEMENTS, PanePlacement } from "@agent-harness/protocol/PanePlacement";

/** Where a terminal stands. A terminal whose process ended stays listed (`exited`) until it is closed, so the pane can show the last screen. */
export const TerminalStatus = { Running: "running", Exited: "exited" } as const;
export type TerminalStatus = (typeof TerminalStatus)[keyof typeof TerminalStatus];
export const TERMINAL_STATUSES = Object.values(TerminalStatus) as [TerminalStatus, ...TerminalStatus[]];

/** What an attached client is sent (besides the gap marker every watch has). */
export const TerminalEventKind = { Output: "output", Resized: "resized", Exit: "exit" } as const;
export type TerminalEventKind = (typeof TerminalEventKind)[keyof typeof TerminalEventKind];
export const TERMINAL_EVENT_KINDS = Object.values(TerminalEventKind) as [TerminalEventKind, ...TerminalEventKind[]];

/** What `terminals.watch` sends: the set of terminals changed. */
export const TerminalChange = { Created: "created", Updated: "updated", Closed: "closed" } as const;
export type TerminalChange = (typeof TerminalChange)[keyof typeof TerminalChange];
export const TERMINAL_CHANGES = Object.values(TerminalChange) as [TerminalChange, ...TerminalChange[]];

/** How the working folder of a terminal was chosen (`resolveTerminalCwd`, plan 5.8). */
export const TerminalCwdSource = { Explicit: "explicit", Session: "session", Project: "project", Default: "default" } as const;
export type TerminalCwdSource = (typeof TerminalCwdSource)[keyof typeof TerminalCwdSource];
export const TERMINAL_CWD_SOURCES = Object.values(TerminalCwdSource) as [TerminalCwdSource, ...TerminalCwdSource[]];

/** `terminals.resize`: `claim` makes the caller the size owner of the terminal; `update` changes the size only if the caller already owns it. */
export const TerminalIntent = { Claim: "claim", Update: "update" } as const;
export type TerminalIntent = (typeof TerminalIntent)[keyof typeof TerminalIntent];
export const TERMINAL_INTENTS = Object.values(TerminalIntent) as [TerminalIntent, ...TerminalIntent[]];

/** `terminals.attach` `restore`: `tail` sends the kept screen first when `after` is older than the ring; `none` sends only what is live. */
export const TerminalRestore = { Tail: "tail", None: "none" } as const;
export type TerminalRestore = (typeof TerminalRestore)[keyof typeof TerminalRestore];
export const TERMINAL_RESTORES = Object.values(TerminalRestore) as [TerminalRestore, ...TerminalRestore[]];

/** The kind of a detected shell, for the picker (`terminals.shells`). */
export const TerminalShellKind = { Bash: "bash", Sh: "sh", Zsh: "zsh", Fish: "fish", Pwsh: "pwsh", Powershell: "powershell", Cmd: "cmd", GitBash: "git_bash", Wsl: "wsl" } as const;
export type TerminalShellKind = (typeof TerminalShellKind)[keyof typeof TerminalShellKind];
export const TERMINAL_SHELL_KINDS = Object.values(TerminalShellKind) as [TerminalShellKind, ...TerminalShellKind[]];

/** At most this many terminals per session. */
export const MAX_TERMINALS_PER_SESSION = 8;
/** At most this many terminals in the host. */
export const MAX_TERMINALS_TOTAL = 16;
/** The replay ring of a terminal, in bytes (about 1 MB). */
export const TERMINAL_RING_BYTES = 1_000_000;
/** The client acks to the engine after about this many characters were written to the screen. */
export const TERMINAL_ACK_CHARS = 5000;
/** The engine pauses reading the pty above this many unacked characters ... */
export const TERMINAL_PAUSE_ABOVE = 100_000;
/** ... and resumes below this many. */
export const TERMINAL_RESUME_BELOW = 5000;
/** Output is coalesced into one event per this many milliseconds. */
export const TERMINAL_COALESCE_MS = 16;
/** One `terminals.input` carries at most this many bytes decoded; more is `terminal_input_too_large`. */
export const TERMINAL_MAX_INPUT_BYTES = 65_536;

/** Who opened a terminal: the user from the dock, or the agent with `terminal_open` (docs/specs/DOCK_WORKSPACE_PLAN.md, 5.3 and 6). */
export const TerminalOpener = { User: "user", Agent: "agent" } as const;
export type TerminalOpener = (typeof TerminalOpener)[keyof typeof TerminalOpener];
export const TERMINAL_OPENERS = Object.values(TerminalOpener) as [TerminalOpener, ...TerminalOpener[]];

/** How a wait ended: one of the three things asked for, or the timeout. */
export const TerminalWaitReason = { Idle: "idle", Text: "text", Exit: "exit", Timeout: "timeout" } as const;
export type TerminalWaitReason = (typeof TerminalWaitReason)[keyof typeof TerminalWaitReason];
export const TERMINAL_WAIT_REASONS = Object.values(TerminalWaitReason) as [TerminalWaitReason, ...TerminalWaitReason[]];

/** What a wait is for: quiet output, a text in the output, or the shell's exit. */
export const TerminalWaitUntil = { Idle: "idle", Text: "text", Exit: "exit" } as const;
export type TerminalWaitUntil = (typeof TerminalWaitUntil)[keyof typeof TerminalWaitUntil];
export const TERMINAL_WAIT_UNTILS = Object.values(TerminalWaitUntil) as [TerminalWaitUntil, ...TerminalWaitUntil[]];

/** How a `terminal_run` ended: the command finished (its mark came), or, with no marks, the output went quiet; else the timeout or the shell's exit. */
export const TerminalRunReason = { Finished: "finished", Idle: "idle", Timeout: "timeout", Exit: "exit" } as const;
export type TerminalRunReason = (typeof TerminalRunReason)[keyof typeof TerminalRunReason];
export const TERMINAL_RUN_REASONS = Object.values(TerminalRunReason) as [TerminalRunReason, ...TerminalRunReason[]];
/** The output of a `terminal_run` is cut to its last this many characters. */
export const TERMINAL_RUN_OUTPUT_CHARS = 20_000;
/** A run in a shell started with marks waits this long for its first mark (the first prompt) before it falls back to waiting for quiet output. */
export const TERMINAL_RUN_MARKS_GRACE_MS = 3000;

/** The most a wait lasts, in milliseconds (a longer ask is clamped). */
export const TERMINAL_WAIT_MAX_MS = 120_000;
/** A wait for `idle` ends after this many milliseconds without output unless asked otherwise. */
export const TERMINAL_WAIT_IDLE_MS = 800;
/** A stream read returns at most this many lines unless asked otherwise, and never more than the cap. */
export const TERMINAL_READ_LINES = 200;
export const TERMINAL_READ_LINES_MAX = 2000;

/** The part of a terminal the agent is told of. */
export type AgentTerminalView = {
  readonly id: string;
  readonly title: string;
  readonly cwd: string;
  readonly shell: string;
  readonly status: TerminalStatus;
  readonly exitCode: number | null;
  readonly opener: TerminalOpener;
  readonly shared: boolean;
  readonly cols: number;
  readonly rows: number;
};

export type AgentTerminalLines = {
  readonly lines: readonly string[];
  /** The line number to pass as `afterLine` next time (lines count from the start of the terminal). */
  readonly nextLine: number;
  /** Lines the ring no longer holds were skipped: the read started at the oldest kept line. */
  readonly truncated: boolean;
  readonly status: TerminalStatus;
  readonly exitCode: number | null;
};

export type AgentTerminalScreen = {
  readonly rows: readonly string[];
  readonly cursor: { readonly row: number; readonly col: number };
  readonly alternate: boolean;
  readonly status: TerminalStatus;
  readonly exitCode: number | null;
};

export type AgentTerminalWait = {
  readonly reason: TerminalWaitReason;
  readonly status: TerminalStatus;
  readonly exitCode: number | null;
  readonly waitedMs: number;
};

export type AgentTerminalRun = {
  readonly reason: TerminalRunReason;
  /** The exit code of the command; null when the shell sends no marks, the command did not finish, or the shell does not say. */
  readonly exitCode: number | null;
  /** The command's output (escapes removed), cut to its last `TERMINAL_RUN_OUTPUT_CHARS` characters. */
  readonly output: string;
  readonly truncated: boolean;
  /** Whether the shell's marks bounded the command; false: the end was found by quiet output. */
  readonly marks: boolean;
  readonly status: TerminalStatus;
  readonly waitedMs: number;
};

/**
 * What the agent's terminal tools call (types only, so `packages/agent` imports it without the host). The host makes one per session
 * (`host.agentTerminals`). A terminal the session may not see (another session's agent terminal) or that does not exist answers
 * `terminal_not_found`; a terminal of the user that exists, is not shared and is targeted for a write answers `terminal_not_shared`
 * (docs/HOST.md, "Terminals").
 */
export interface AgentTerminalPort {
  open(input: { readonly cwd?: string; readonly shell?: string; readonly title?: string; readonly cols?: number; readonly rows?: number }): Promise<AgentTerminalView>;
  list(): readonly AgentTerminalView[];
  readLines(id: string, input?: { readonly afterLine?: number; readonly maxLines?: number }): AgentTerminalLines;
  readScreen(id: string): Promise<AgentTerminalScreen>;
  send(id: string, input: { readonly text?: string; readonly enter?: boolean; readonly interrupt?: boolean }): { readonly bytes: number };
  wait(id: string, input: { readonly until: TerminalWaitUntil; readonly text?: string; readonly idleMs?: number; readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<AgentTerminalWait>;
  /** Type one command line and wait for it to finish (its end mark), at most `timeoutMs`; without marks, wait for quiet output and say `marks: false`. */
  run(id: string, input: { readonly command: string; readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<AgentTerminalRun>;
  close(id: string): Promise<{ readonly closed: boolean }>;
}


export { PANE_PLACEMENTS, PanePlacement } from "@agent-harness/protocol/PanePlacement";

export const TerminalStatus = { Running: "running", Exited: "exited" } as const;
export type TerminalStatus = (typeof TerminalStatus)[keyof typeof TerminalStatus];
export const TERMINAL_STATUSES = Object.values(TerminalStatus) as [TerminalStatus, ...TerminalStatus[]];

export const TerminalEventKind = { Output: "output", Resized: "resized", Exit: "exit" } as const;
export type TerminalEventKind = (typeof TerminalEventKind)[keyof typeof TerminalEventKind];
export const TERMINAL_EVENT_KINDS = Object.values(TerminalEventKind) as [TerminalEventKind, ...TerminalEventKind[]];

export const TerminalChange = { Created: "created", Updated: "updated", Closed: "closed" } as const;
export type TerminalChange = (typeof TerminalChange)[keyof typeof TerminalChange];
export const TERMINAL_CHANGES = Object.values(TerminalChange) as [TerminalChange, ...TerminalChange[]];

export const TerminalCwdSource = { Explicit: "explicit", Session: "session", Project: "project", Default: "default" } as const;
export type TerminalCwdSource = (typeof TerminalCwdSource)[keyof typeof TerminalCwdSource];
export const TERMINAL_CWD_SOURCES = Object.values(TerminalCwdSource) as [TerminalCwdSource, ...TerminalCwdSource[]];

export const TerminalIntent = { Claim: "claim", Update: "update" } as const;
export type TerminalIntent = (typeof TerminalIntent)[keyof typeof TerminalIntent];
export const TERMINAL_INTENTS = Object.values(TerminalIntent) as [TerminalIntent, ...TerminalIntent[]];

export const TerminalRestore = { Tail: "tail", None: "none" } as const;
export type TerminalRestore = (typeof TerminalRestore)[keyof typeof TerminalRestore];
export const TERMINAL_RESTORES = Object.values(TerminalRestore) as [TerminalRestore, ...TerminalRestore[]];

export const TerminalShellKind = { Bash: "bash", Sh: "sh", Zsh: "zsh", Fish: "fish", Pwsh: "pwsh", Powershell: "powershell", Cmd: "cmd", GitBash: "git_bash", Wsl: "wsl" } as const;
export type TerminalShellKind = (typeof TerminalShellKind)[keyof typeof TerminalShellKind];
export const TERMINAL_SHELL_KINDS = Object.values(TerminalShellKind) as [TerminalShellKind, ...TerminalShellKind[]];

export const MAX_TERMINALS_PER_SESSION = 8;
export const MAX_TERMINALS_TOTAL = 16;
export const TERMINAL_RING_BYTES = 1_000_000;
export const TERMINAL_ACK_CHARS = 5000;
export const TERMINAL_PAUSE_ABOVE = 100_000;
export const TERMINAL_RESUME_BELOW = 5000;
export const TERMINAL_COALESCE_MS = 16;
export const TERMINAL_MAX_INPUT_BYTES = 65_536;

export const TerminalOpener = { User: "user", Agent: "agent" } as const;
export type TerminalOpener = (typeof TerminalOpener)[keyof typeof TerminalOpener];
export const TERMINAL_OPENERS = Object.values(TerminalOpener) as [TerminalOpener, ...TerminalOpener[]];

export const TerminalWaitReason = { Idle: "idle", Text: "text", Exit: "exit", Timeout: "timeout" } as const;
export type TerminalWaitReason = (typeof TerminalWaitReason)[keyof typeof TerminalWaitReason];
export const TERMINAL_WAIT_REASONS = Object.values(TerminalWaitReason) as [TerminalWaitReason, ...TerminalWaitReason[]];

export const TerminalWaitUntil = { Idle: "idle", Text: "text", Exit: "exit" } as const;
export type TerminalWaitUntil = (typeof TerminalWaitUntil)[keyof typeof TerminalWaitUntil];
export const TERMINAL_WAIT_UNTILS = Object.values(TerminalWaitUntil) as [TerminalWaitUntil, ...TerminalWaitUntil[]];

export const TerminalRunReason = { Finished: "finished", Idle: "idle", Timeout: "timeout", Exit: "exit" } as const;
export type TerminalRunReason = (typeof TerminalRunReason)[keyof typeof TerminalRunReason];
export const TERMINAL_RUN_REASONS = Object.values(TerminalRunReason) as [TerminalRunReason, ...TerminalRunReason[]];
export const TERMINAL_RUN_OUTPUT_CHARS = 20_000;
export const TERMINAL_RUN_MARKS_GRACE_MS = 3000;

export const TERMINAL_WAIT_MAX_MS = 120_000;
export const TERMINAL_WAIT_IDLE_MS = 800;
export const TERMINAL_READ_LINES = 200;
export const TERMINAL_READ_LINES_MAX = 2000;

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
  readonly nextLine: number;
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
  readonly exitCode: number | null;
  readonly output: string;
  readonly truncated: boolean;
  readonly marks: boolean;
  readonly status: TerminalStatus;
  readonly waitedMs: number;
};

export interface AgentTerminalPort {
  open(input: { readonly cwd?: string; readonly shell?: string; readonly title?: string; readonly cols?: number; readonly rows?: number }): Promise<AgentTerminalView>;
  list(): readonly AgentTerminalView[];
  readLines(id: string, input?: { readonly afterLine?: number; readonly maxLines?: number }): AgentTerminalLines;
  readScreen(id: string): Promise<AgentTerminalScreen>;
  send(id: string, input: { readonly text?: string; readonly enter?: boolean; readonly interrupt?: boolean }): { readonly bytes: number };
  wait(id: string, input: { readonly until: TerminalWaitUntil; readonly text?: string; readonly idleMs?: number; readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<AgentTerminalWait>;
  run(id: string, input: { readonly command: string; readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<AgentTerminalRun>;
  close(id: string): Promise<{ readonly closed: boolean }>;
}

import { AiErrorCode, MAX_TERMINALS_PER_SESSION, MAX_TERMINALS_TOTAL, TERMINAL_COALESCE_MS, TERMINAL_MAX_INPUT_BYTES, TERMINAL_PAUSE_ABOVE, TERMINAL_READ_LINES, TERMINAL_READ_LINES_MAX, TERMINAL_RESUME_BELOW, TERMINAL_RING_BYTES, TERMINAL_RUN_MARKS_GRACE_MS, TERMINAL_RUN_OUTPUT_CHARS, TERMINAL_WAIT_IDLE_MS, TERMINAL_WAIT_MAX_MS, TerminalChange, TerminalCwdSource, TerminalEventKind, TerminalIntent, TerminalOpener, TerminalRestore, TerminalStatus, TerminalRunReason, TerminalWaitReason, TerminalWaitUntil } from "@agent-harness/core";
import { SECRET_ENV_NAMES, processWindowsEnvironment, scrubbedEnvironment } from "@agent-harness/agent";

import { TerminalError } from "./Errors";
import { countNewlines, logicalLines, readLineWindow, stripEscapes } from "./Lines";
import { CommandTracker, MarkScanner } from "./Marks";
import { ScreenEmulator } from "./Screen";
import type { ScreenRead } from "./Screen";
import type { PtyDriver, PtyHandle } from "./PtyDriver";
import { Ring } from "./Ring";
import { shellIntegration, shellLaunch } from "./Shells";
import type { DetectedShell } from "./Shells";

/**
 * The terminals of the host (docs/specs/DOCK_WORKSPACE_PLAN.md, 5.3 and D4.2). Each terminal is a pty (`PtyDriver`) with a replay ring, byte offsets,
 * output coalesced every 16 ms, client-ack flow control (the pty is paused above 100000 unacked characters and resumed below 5000, with a stall
 * timer), one size owner, and a limit of 8 per chat and 16 in all. The registry knows nothing of access: the host's methods check who may.
 *
 * Closing a terminal kills the shell's process tree first, then closes the pty. `disposeAll` (host stop, `host.drain`) does that for every terminal
 * and tells the attached clients first, in the terminal itself.
 */

/** What the shell process says: its id (null when unknown or ended) and, once it ended, its exit code. Read together with `status`. */
type TerminalProcess = {
  readonly pid: number | null;
  readonly exitCode: number | null;
};

/** A terminal as the wire's `Terminal` has it (camelCase; the API spells it). */
export type TerminalView = TerminalProcess & {
  readonly id: string;
  readonly title: string;
  readonly cwd: string;
  readonly cwdSource: TerminalCwdSource;
  readonly shell: string;
  readonly status: TerminalStatus;
  readonly cols: number;
  readonly rows: number;
  readonly head: number;
  readonly sessionId?: string;
  readonly projectId?: string;
  readonly opener: TerminalOpener;
  /** For an agent-opened terminal, the chat of the agent that owns it. */
  readonly ownerSessionId?: string;
  /** A terminal of the user that the agent may read and type into. */
  readonly shared: boolean;
  readonly createdAt: string;
};

export type TerminalCreate = {
  /** Who opened it: the size owner at first. */
  readonly ownerId: string;
  readonly shell: DetectedShell;
  readonly cwd: string;
  readonly cwdSource: TerminalCwdSource;
  readonly cols: number;
  readonly rows: number;
  readonly title?: string;
  readonly sessionId?: string;
  readonly projectId?: string;
  readonly idempotencyKey?: string;
  /** Default `user`. */
  readonly opener?: TerminalOpener;
  /** The chat of the agent that opens it (`opener: agent`). */
  readonly ownerSessionId?: string;
  /** The shell starts with the environment of the agent's own shell tool (`scrubbedEnvironment`) instead of the user's. */
  readonly agentEnv?: boolean;
  readonly runtimeEnv?: Readonly<Record<string, string>>;
};

export type LinesRead = {
  readonly lines: string[];
  readonly nextLine: number;
  readonly truncated: boolean;
  readonly status: TerminalStatus;
  readonly exitCode: number | null;
};

export type WaitInput = {
  readonly until: TerminalWaitUntil;
  readonly text?: string;
  readonly idleMs?: number;
  readonly timeoutMs?: number;
  /** For `text`: look in the output from this byte offset (default: from the last input, else the output that arrives after the call). */
  readonly sinceOffset?: number;
  readonly signal?: AbortSignal;
};

/** What `runCommand` answers (the port's `AgentTerminalRun`). */
export type RunResult = {
  readonly reason: TerminalRunReason;
  readonly exitCode: number | null;
  readonly output: string;
  readonly truncated: boolean;
  readonly marks: boolean;
  readonly status: TerminalStatus;
  readonly waitedMs: number;
};

export type WaitResult = { readonly reason: TerminalWaitReason; readonly status: TerminalStatus; readonly exitCode: number | null; readonly waitedMs: number };

export type TerminalListFilter = { readonly sessionId?: string; readonly projectId?: string; readonly status?: TerminalStatus };

/** What an attached client is sent (camelCase; `kind` values are `TerminalEventKind`). Items carry the cursor to resume after. */
export type TerminalStreamItem = {
  readonly cursor: string;
  readonly event: unknown;
  readonly end?: boolean;
  /** The reader fell behind: the transport closes it with `closed.reason: lagged` and the cursor. */
  readonly lagged?: boolean;
};

export type TerminalChangeItem = { readonly cursor: string; readonly event: unknown };

export type TerminalRegistryOptions = {
  readonly driver: PtyDriver;
  /** The environment a terminal starts from (the user's own); the secrets are taken out (`terminalEnvironment`). Default `process.env`. */
  readonly env?: () => Readonly<Record<string, string | undefined>>;
  readonly ringBytes?: number;
  readonly coalesceMs?: number;
  /** A paused pty with no ack for this long is resumed and its readers are told they lagged. Default 10000. */
  readonly stallMs?: number;
  readonly maxPerSession?: number;
  readonly maxTotal?: number;
  readonly now?: () => Date;
};

/** The user's environment minus what may hold a credential (the engine's own token and the provider keys), with the terminal's `TERM`. */
export function terminalEnvironment(source: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && !SECRET_ENV_NAMES.some((pattern) => pattern.test(name))) {
      kept[name] = value;
    }
  }
  return { ...kept, TERM: "xterm-256color", COLORTERM: "truecolor" };
}

/** One output event is at most this many bytes (a replay of the ring is cut into frames of this size). */
const FRAME_BYTES = 48 * 1024;
const WATCH_LOG = 1000;

type Sub = {
  readonly queue: TerminalStreamItem[];
  bytes: number;
  lagged: boolean;
  closed: boolean;
  wake: (() => void) | null;
};

type Entry = {
  readonly view: { -readonly [K in keyof TerminalView]: TerminalView[K] };
  readonly handle: PtyHandle;
  readonly ring: Ring;
  readonly subs: Set<Sub>;
  readonly decoder: TextDecoder;
  readonly ownerId: string;
  readonly idempotencyKey: string | null;
  readonly screen: ScreenEmulator;
  /** OSC 633 marks in the output (`Marks.ts`): the scanner finds them, the tracker follows the command. */
  readonly scanner: MarkScanner;
  readonly tracker: CommandTracker;
  /** The shell was started with the changes that make it emit marks (`shellIntegration`). */
  readonly integrated: boolean;
  readonly waiters: Set<() => void>;
  /** How many \n the pty ever wrote: line numbers count from the start of the terminal, whatever the ring dropped. */
  lineBreaks: number;
  /** The ring offset when something was last typed (by anyone): a wait for a text looks from there. */
  inputHead: number | null;
  lastOutputAt: number;
  sizeOwner: string;
  pending: Uint8Array[];
  pendingOffset: number;
  flushTimer: ReturnType<typeof setTimeout> | null;
  unacked: number;
  paused: boolean;
  stallTimer: ReturnType<typeof setTimeout> | null;
  ended: boolean;
};

type LoggedChange = { readonly seq: number; readonly change: TerminalChange; readonly terminal: TerminalView };

export class TerminalRegistry {
  private readonly entries = new Map<string, Entry>();
  private readonly byKey = new Map<string, string>();
  private readonly log: LoggedChange[] = [];
  private seq = 0;
  private nextId = 0;
  private readonly watchers = new Set<() => void>();
  private disposed = false;

  constructor(private readonly options: TerminalRegistryOptions) {}

  private get ringBytes(): number {
    return this.options.ringBytes ?? TERMINAL_RING_BYTES;
  }

  /** Open a terminal. A repeat with the same `idempotencyKey` (of the same opener) answers the terminal it made. */
  create(input: TerminalCreate): TerminalView {
    if (this.disposed) {
      throw new TerminalError(AiErrorCode.TerminalsNotConfigured, "the host is stopping");
    }
    const key = input.idempotencyKey === undefined ? null : `${input.ownerId}\u0000${input.idempotencyKey}`;
    const known = key === null ? undefined : this.entries.get(this.byKey.get(key) ?? "");
    if (known !== undefined) {
      return this.snapshot(known);
    }
    if (this.entries.size >= (this.options.maxTotal ?? MAX_TERMINALS_TOTAL)) {
      throw new TerminalError(AiErrorCode.TerminalLimitReached, `the host runs ${this.entries.size} terminals: close one first`, { limit: this.options.maxTotal ?? MAX_TERMINALS_TOTAL, scope: "host" });
    }
    const perSession = this.options.maxPerSession ?? MAX_TERMINALS_PER_SESSION;
    if (input.sessionId !== undefined && [...this.entries.values()].filter((entry) => entry.view.sessionId === input.sessionId).length >= perSession) {
      throw new TerminalError(AiErrorCode.TerminalLimitReached, `this chat has ${perSession} terminals: close one first`, { limit: perSession, scope: "session" });
    }
    // marks are opt-in: only the agent's terminals ask for them, the person's shell is left as it is
    const integration = input.agentEnv === true ? shellIntegration(input.shell) : null;
    const launch = shellLaunch(input.shell, input.cwd);
    const handle = this.options.driver.spawn({
      file: launch.file,
      args: [...launch.args, ...(integration?.args ?? [])],
      cwd: input.cwd,
      env: { ...(input.agentEnv === true ? { ...scrubbedEnvironment((this.options.env ?? processWindowsEnvironment)()), TERM: "xterm-256color", COLORTERM: "truecolor" } : terminalEnvironment({ ...(this.options.env ?? processWindowsEnvironment)(), ...input.runtimeEnv })), ...integration?.env },
      cols: input.cols,
      rows: input.rows,
      interruptKillsChildren: input.shell.interruptKillsChildren,
    });
    const id = `term_${Date.now().toString(36)}${(++this.nextId).toString(36)}`;
    const entry: Entry = {
      view: {
        id,
        title: input.title ?? input.shell.label,
        cwd: input.cwd,
        cwdSource: input.cwdSource,
        shell: input.shell.id,
        pid: handle.pid,
        status: TerminalStatus.Running,
        exitCode: null,
        cols: input.cols,
        rows: input.rows,
        head: 0,
        ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
        ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
        opener: input.opener ?? TerminalOpener.User,
        ...(input.ownerSessionId === undefined ? {} : { ownerSessionId: input.ownerSessionId }),
        shared: false,
        createdAt: (this.options.now ?? (() => new Date()))().toISOString(),
      },
      handle,
      ring: new Ring(this.ringBytes),
      subs: new Set(),
      decoder: new TextDecoder(),
      ownerId: input.ownerId,
      idempotencyKey: key,
      screen: new ScreenEmulator(input.cols, input.rows),
      scanner: new MarkScanner(),
      tracker: new CommandTracker(),
      integrated: integration !== null,
      waiters: new Set(),
      lineBreaks: 0,
      inputHead: null,
      lastOutputAt: Date.now(),
      sizeOwner: input.ownerId,
      pending: [],
      pendingOffset: 0,
      flushTimer: null,
      unacked: 0,
      paused: false,
      stallTimer: null,
      ended: false,
    };
    this.entries.set(id, entry);
    if (key !== null) {
      this.byKey.set(key, id);
    }
    handle.onData((chunk) => this.feed(entry, chunk));
    handle.onExit((exit) => this.exited(entry, exit.code));
    this.record(TerminalChange.Created, entry);
    return this.snapshot(entry);
  }

  list(filter: TerminalListFilter = {}): TerminalView[] {
    return [...this.entries.values()]
      .filter((entry) => (filter.sessionId === undefined || entry.view.sessionId === filter.sessionId) && (filter.projectId === undefined || entry.view.projectId === filter.projectId) && (filter.status === undefined || entry.view.status === filter.status))
      .map((entry) => this.snapshot(entry))
      .reverse();
  }

  get(id: string): TerminalView {
    return this.snapshot(this.entry(id));
  }

  /** The terminals that are open now (running or exited, not closed). */
  get size(): number {
    return this.entries.size;
  }

  /** The OS process ids of the running shells (a test asserts none is left). */
  pids(): number[] {
    return [...this.entries.values()].map((entry) => entry.view.pid).filter((pid): pid is number => pid !== null);
  }

  /** Close: the shell's tree is killed first, then the pty is closed, and the terminal is forgotten. */
  async close(id: string): Promise<void> {
    const entry = this.entry(id);
    this.forget(entry);
    await this.stop(entry);
    this.record(TerminalChange.Closed, entry);
  }

  resize(id: string, clientId: string, cols: number, rows: number, intent: TerminalIntent): { readonly cols: number; readonly rows: number; readonly owner: boolean } {
    const entry = this.entry(id);
    if (intent === TerminalIntent.Claim) {
      entry.sizeOwner = clientId;
    }
    if (entry.sizeOwner !== clientId) {
      return { cols: entry.view.cols, rows: entry.view.rows, owner: false };
    }
    if (entry.view.status === TerminalStatus.Running && (entry.view.cols !== cols || entry.view.rows !== rows)) {
      // what the shell printed at the old size reaches the clients first: a client resizes its screen at this point of the stream
      this.flush(entry);
      entry.view.cols = cols;
      entry.view.rows = rows;
      entry.handle.resize(cols, rows);
      entry.screen.resize(cols, rows);
      this.push(entry, { cursor: String(entry.ring.head), event: { kind: TerminalEventKind.Resized, cols, rows } });
      this.record(TerminalChange.Updated, entry);
    }
    return { cols, rows, owner: true };
  }

  /** Type: at most the input limit (`terminal_input_too_large`). A lone Ctrl-C is an interrupt (`PtyHandle.interrupt`). Input to an ended shell is dropped. */
  input(id: string, data: Uint8Array): number {
    if (data.length > TERMINAL_MAX_INPUT_BYTES) {
      throw new TerminalError(AiErrorCode.TerminalInputTooLarge, `one input is at most ${TERMINAL_MAX_INPUT_BYTES} bytes`, { limit: TERMINAL_MAX_INPUT_BYTES, bytes: data.length });
    }
    const entry = this.entry(id);
    if (entry.view.status !== TerminalStatus.Running) {
      return 0;
    }
    entry.inputHead = entry.ring.head;
    if (data.length === 1 && data[0] === 0x03) {
      entry.handle.interrupt();
    } else {
      entry.handle.write(data);
    }
    return data.length;
  }

  /** Share a terminal of the user with the agent (or take it back) and rename it; the change is sent on the watch. */
  update(id: string, patch: { readonly shared?: boolean | undefined; readonly title?: string | undefined }): TerminalView {
    const entry = this.entry(id);
    if (patch.shared !== undefined && entry.view.opener === TerminalOpener.User) {
      entry.view.shared = patch.shared;
    }
    if (patch.title !== undefined) {
      entry.view.title = patch.title;
    }
    this.record(TerminalChange.Updated, entry);
    return this.snapshot(entry);
  }

  /** Ctrl-C. A shell that ignores it on Windows (PowerShell, cmd) has what it runs killed after a grace period (`PtyHandle.interrupt`); the shell stays. */
  interrupt(id: string): number {
    return this.input(id, new Uint8Array([0x03]));
  }

  /** The text lines after `afterLine`, escapes stripped; line numbers count from the start of the terminal (`Lines.ts`). */
  readLines(id: string, afterLine = 0, maxLines = TERMINAL_READ_LINES): LinesRead {
    const entry = this.entry(id);
    const read = entry.ring.read(0);
    const bytes = Buffer.concat(read.chunks.map((chunk) => chunk.data));
    const firstLine = entry.lineBreaks - countNewlines(bytes);
    const window = readLineWindow(new TextDecoder().decode(bytes), firstLine, read.floor > 0, Math.max(0, afterLine), Math.min(Math.max(1, maxLines), TERMINAL_READ_LINES_MAX));
    return { ...window, status: entry.view.status, exitCode: entry.view.exitCode };
  }

  /** The rendered screen (rows, cursor, alternate buffer) of the terminal's headless emulator. */
  async readScreen(id: string): Promise<ScreenRead & { readonly status: TerminalStatus; readonly exitCode: number | null }> {
    const entry = this.entry(id);
    return { ...(await entry.screen.read()), status: entry.view.status, exitCode: entry.view.exitCode };
  }

  /**
   * Wait for the output to go quiet (`idle`, `idleMs` default 800), for a text to show in it (`text`, in the output since the last input), or for the shell to end (`exit`).
   * Always bounded: `timeoutMs` is clamped to 120000. A terminal that ends or is closed during the wait ends it with `exit`.
   */
  waitFor(id: string, input: WaitInput): Promise<WaitResult> {
    const entry = this.entry(id);
    const started = Date.now();
    const timeoutMs = Math.min(Math.max(1, input.timeoutMs ?? TERMINAL_WAIT_MAX_MS), TERMINAL_WAIT_MAX_MS);
    const idleMs = Math.max(1, input.idleMs ?? TERMINAL_WAIT_IDLE_MS);
    const since = input.sinceOffset ?? entry.inputHead ?? entry.ring.head;
    entry.lastOutputAt = Math.max(entry.lastOutputAt, started);
    return new Promise<WaitResult>((resolve) => {
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      const done = (reason: TerminalWaitReason): void => {
        if (idleTimer !== null) {
          clearTimeout(idleTimer);
        }
        clearTimeout(timeout);
        entry.waiters.delete(check);
        input.signal?.removeEventListener("abort", abort);
        resolve({ reason, status: entry.view.status, exitCode: entry.view.exitCode, waitedMs: Date.now() - started });
      };
      const abort = (): void => done(TerminalWaitReason.Timeout);
      const check = (): void => {
        if (entry.view.status === TerminalStatus.Exited || !this.entries.has(entry.view.id)) {
          done(TerminalWaitReason.Exit);
        } else if (input.until === TerminalWaitUntil.Text && input.text !== undefined && this.shows(entry, since, input.text)) {
          done(TerminalWaitReason.Text);
        } else if (input.until === TerminalWaitUntil.Idle) {
          if (idleTimer !== null) {
            clearTimeout(idleTimer);
          }
          idleTimer = setTimeout(() => (Date.now() - entry.lastOutputAt >= idleMs ? done(TerminalWaitReason.Idle) : check()), Math.max(0, entry.lastOutputAt + idleMs - Date.now()));
        }
      };
      const timeout = setTimeout(() => done(TerminalWaitReason.Timeout), timeoutMs);
      entry.waiters.add(check);
      input.signal?.addEventListener("abort", abort, { once: true });
      if (input.signal?.aborted === true) {
        abort();
        return;
      }
      check();
    });
  }

  /**
   * Type one command line and wait for its end mark (OSC 633 `D`), at most `timeoutMs` (clamped as a wait is). The answer is the exit code and the output between the
   * command's start and end marks (the typed text's echo is dropped when the shell sends no start mark). A shell that sends no marks (none was set up, or its rc file
   * removed them) answers `marks: false`: the call waits for quiet output instead, and the exit code is null.
   */
  async runCommand(id: string, input: { readonly command: string; readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<RunResult> {
    const entry = this.entry(id);
    const started = Date.now();
    const timeoutMs = Math.min(Math.max(1, input.timeoutMs ?? TERMINAL_WAIT_MAX_MS), TERMINAL_WAIT_MAX_MS);
    if (entry.view.status !== TerminalStatus.Running) {
      return this.runResult(entry, TerminalRunReason.Exit, null, this.outputOf(entry, entry.ring.head, entry.ring.head, null), false, started);
    }
    if (!entry.tracker.seen && entry.integrated) {
      // the shell was set up for marks and has not shown its first prompt yet
      await this.until(entry, () => (entry.tracker.seen ? true : null), Math.min(TERMINAL_RUN_MARKS_GRACE_MS, timeoutMs), input.signal);
    }
    const marks = entry.tracker.seen;
    const from = entry.ring.head;
    this.input(id, new TextEncoder().encode(`${input.command}\r`));
    if (!marks) {
      const waited = await this.waitFor(id, { until: TerminalWaitUntil.Idle, timeoutMs: Math.max(1, timeoutMs - (Date.now() - started)), sinceOffset: from, ...(input.signal === undefined ? {} : { signal: input.signal }) });
      const reason = waited.reason === TerminalWaitReason.Idle ? TerminalRunReason.Idle : waited.reason === TerminalWaitReason.Exit ? TerminalRunReason.Exit : TerminalRunReason.Timeout;
      return this.runResult(entry, reason, null, this.outputOf(entry, from, entry.ring.head, input.command), false, started);
    }
    const finished = await this.until(entry, () => (entry.tracker.last !== null && entry.tracker.last.endOffset >= from ? entry.tracker.last : null), Math.max(1, timeoutMs - (Date.now() - started)), input.signal);
    if (finished === null) {
      const gone = (entry.view.status as TerminalStatus) === TerminalStatus.Exited || !this.entries.has(entry.view.id);
      return this.runResult(entry, gone ? TerminalRunReason.Exit : TerminalRunReason.Timeout, null, this.outputOf(entry, from, entry.ring.head, input.command), true, started);
    }
    const start = finished.startOffset !== null && finished.startOffset >= from ? finished.startOffset : from;
    return this.runResult(entry, TerminalRunReason.Finished, finished.exitCode, this.outputOf(entry, start, finished.endOffset, finished.startOffset === null ? input.command : null), true, started);
  }

  /** The last finished command's output and exit code, or null when no command finished yet or the shell sends no marks. Its output may start before the ring (`truncated`). */
  readLastCommand(id: string): { readonly exitCode: number | null; readonly output: string; readonly truncated: boolean; readonly commandLine: string | null } | null {
    const entry = this.entry(id);
    const last = entry.tracker.last;
    if (last === null) {
      return null;
    }
    const text = this.outputOf(entry, last.startOffset ?? last.endOffset, last.endOffset, null);
    return { exitCode: last.exitCode, output: text.output, truncated: text.truncated || (last.startOffset !== null && last.startOffset < entry.ring.floor), commandLine: last.commandLine };
  }

  /** Whether the terminal's shell has sent marks. */
  hasMarks(id: string): boolean {
    return this.entry(id).tracker.seen;
  }

  private runResult(entry: Entry, reason: TerminalRunReason, exitCode: number | null, text: { readonly output: string; readonly truncated: boolean }, marks: boolean, started: number): RunResult {
    return { reason, exitCode, output: text.output, truncated: text.truncated, marks, status: entry.view.status, waitedMs: Date.now() - started };
  }

  /** The text of the ring from `from` to `to` (escapes removed, last `TERMINAL_RUN_OUTPUT_CHARS` kept); `echo` is the typed line whose echo, if it is the first line, is dropped. */
  private outputOf(entry: Entry, from: number, to: number, echo: string | null): { readonly output: string; readonly truncated: boolean } {
    const read = entry.ring.read(from);
    const bytes = Buffer.concat(read.chunks.map((chunk) => chunk.data)).subarray(0, Math.max(0, to - Math.max(from, read.floor)));
    let lines = logicalLines(new TextDecoder().decode(bytes));
    if (echo !== null && lines.length > 0 && (lines[0] ?? "").includes(echo.trim())) {
      lines = lines.slice(1);
    }
    const output = lines.join("\n").replace(/^\n+/, "").trimEnd();
    const cut = output.length > TERMINAL_RUN_OUTPUT_CHARS;
    return { output: cut ? output.slice(output.length - TERMINAL_RUN_OUTPUT_CHARS) : output, truncated: read.gap || cut };
  }

  /** Resolve with what `test` returns once it is not null (checked at every output and at the terminal's end), or null at the timeout, the abort, or the terminal's end. */
  private until<T>(entry: Entry, test: () => T | null, timeoutMs: number, signal?: AbortSignal): Promise<T | null> {
    return new Promise<T | null>((resolve) => {
      const done = (value: T | null): void => {
        clearTimeout(timer);
        entry.waiters.delete(check);
        signal?.removeEventListener("abort", abort);
        resolve(value);
      };
      const abort = (): void => done(null);
      const check = (): void => {
        const value = test();
        if (value !== null) {
          done(value);
        } else if (entry.view.status === TerminalStatus.Exited || !this.entries.has(entry.view.id)) {
          done(null);
        }
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      entry.waiters.add(check);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted === true) {
        abort();
        return;
      }
      check();
    });
  }

  /** Whether `text` shows in the output written from `since` on (escapes stripped; the last 256 KB at most). */
  private shows(entry: Entry, since: number, text: string): boolean {
    const read = entry.ring.read(Math.max(since, entry.ring.head - 262_144));
    return stripEscapes(new TextDecoder().decode(Buffer.concat(read.chunks.map((chunk) => chunk.data)))).includes(text);
  }

  private wake(entry: Entry): void {
    for (const waiter of [...entry.waiters]) {
      waiter();
    }
  }

  /** The client has written `chars` characters to its screen: flow control. */
  ack(id: string, chars: number): void {
    const entry = this.entry(id);
    entry.unacked = Math.max(0, entry.unacked - chars);
    if (entry.paused) {
      if (entry.unacked < TERMINAL_RESUME_BELOW) {
        this.resume(entry);
      } else {
        this.armStall(entry);
      }
    }
  }

  /**
   * The output of a terminal, as items for the transport. A cursor is the byte offset after the event. Without `after` the whole ring is replayed;
   * an `after` older than the ring gives a gap marker first, and the kept screen after it when `restore` is `tail`.
   */
  attach(id: string, options: { readonly after?: number; readonly restore?: TerminalRestore; readonly signal?: AbortSignal } = {}): AsyncGenerator<TerminalStreamItem, void, undefined> {
    const entry = this.entry(id);
    this.flush(entry);
    const sub: Sub = { queue: [], bytes: 0, lagged: false, closed: false, wake: null };
    // everything up to here is read from the ring and everything after it arrives through the subscription: no await in between
    const read = entry.ring.read(options.after ?? 0);
    const replay: TerminalStreamItem[] = [];
    if (read.gap && options.after !== undefined) {
      replay.push({ cursor: String(read.head), event: { kind: "gap", floor: read.floor, head: read.head } });
    }
    const wantsScreen = options.after === undefined || !read.gap || options.restore === TerminalRestore.Tail;
    if (wantsScreen) {
      // the chunks of the ring are contiguous: one run of bytes, cut into frames
      const first = read.chunks[0];
      const run = Buffer.concat(read.chunks.map((chunk) => chunk.data));
      for (let at = 0; first !== undefined && at < run.length; at += FRAME_BYTES) {
        replay.push(this.outputItem(first.offset + at, run.subarray(at, at + FRAME_BYTES)));
      }
    }
    entry.subs.add(sub);
    this.account(entry, replay.reduce((sum, item) => sum + this.charsOf(entry, item), 0));
    return this.stream(entry, sub, replay, options);
  }

  private async *stream(entry: Entry, sub: Sub, replay: readonly TerminalStreamItem[], options: { readonly signal?: AbortSignal }): AsyncGenerator<TerminalStreamItem, void, undefined> {
    const finish = (): void => {
      entry.subs.delete(sub);
      sub.closed = true;
      if (entry.subs.size === 0 && entry.paused) {
        entry.unacked = 0;
        this.resume(entry);
      }
    };
    const abort = (): void => {
      sub.closed = true;
      sub.wake?.();
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    try {
      for (const item of replay) {
        yield item;
      }
      if (entry.view.status === TerminalStatus.Exited) {
        yield this.exitItem(entry);
        return;
      }
      for (;;) {
        const next = sub.queue.shift();
        if (next !== undefined) {
          sub.bytes -= this.sizeOf(next);
          yield next;
          if (next.end === true) {
            return;
          }
          continue;
        }
        if (sub.lagged) {
          yield { cursor: String(entry.ring.head), event: null, lagged: true };
          return;
        }
        if (sub.closed || options.signal?.aborted === true) {
          return;
        }
        await new Promise<void>((resolve) => {
          sub.wake = resolve;
        });
        sub.wake = null;
      }
    } finally {
      options.signal?.removeEventListener("abort", abort);
      finish();
    }
  }

  /** The set of terminals as it changes: the current ones first (`created`), then live; with `after` the log from there (a gap when it is older). */
  async *watch(options: { readonly after?: number; readonly signal?: AbortSignal; readonly filter?: (terminal: TerminalView) => boolean } = {}): AsyncGenerator<TerminalChangeItem, void, undefined> {
    const keep = options.filter ?? (() => true);
    let seen = options.after ?? this.seq;
    if (options.after === undefined) {
      for (const terminal of this.list().reverse()) {
        if (keep(terminal)) {
          yield { cursor: String(this.seq), event: { change: TerminalChange.Created, terminal } };
        }
      }
    } else if (this.log.length > 0 && options.after < (this.log[0] as LoggedChange).seq - 1) {
      yield { cursor: String(this.seq), event: { kind: "gap", floor: (this.log[0] as LoggedChange).seq, head: this.seq } };
    }
    for (;;) {
      for (const logged of this.log.filter((entry) => entry.seq > seen)) {
        seen = logged.seq;
        if (keep(logged.terminal)) {
          yield { cursor: String(logged.seq), event: { change: logged.change, terminal: logged.terminal } };
        }
      }
      if (options.signal?.aborted === true || this.disposed) {
        return;
      }
      await new Promise<void>((resolve) => {
        const done = (): void => {
          this.watchers.delete(done);
          options.signal?.removeEventListener("abort", done);
          resolve();
        };
        this.watchers.add(done);
        options.signal?.addEventListener("abort", done, { once: true });
        if (this.seq > seen) {
          done();
        }
      });
    }
  }

  /** The host is stopping (or draining): tell every attached client, then kill every tree and close every pty. */
  async disposeAll(notice = "the host is stopping: this terminal is closed"): Promise<void> {
    this.disposed = true;
    const all = [...this.entries.values()];
    for (const entry of all) {
      if (entry.view.status === TerminalStatus.Running) {
        this.feed(entry, new TextEncoder().encode(`\r\n\x1b[33m[${notice}]\x1b[0m\r\n`));
        this.flush(entry);
      }
      this.forget(entry);
    }
    await Promise.all(all.map((entry) => this.stop(entry)));
    for (const entry of all) {
      this.record(TerminalChange.Closed, entry);
    }
    for (const wake of [...this.watchers]) {
      wake();
    }
  }

  // --- internals

  private entry(id: string): Entry {
    const entry = this.entries.get(id);
    if (entry === undefined) {
      throw new TerminalError(AiErrorCode.TerminalNotFound, `no terminal ${id}`, { id });
    }
    return entry;
  }

  private snapshot(entry: Entry): TerminalView {
    return { ...entry.view, head: entry.ring.head };
  }

  /** Remove from the table, end the readers, stop timers. */
  private forget(entry: Entry): void {
    this.entries.delete(entry.view.id);
    if (entry.idempotencyKey !== null) {
      this.byKey.delete(entry.idempotencyKey);
    }
    if (entry.flushTimer !== null) {
      clearTimeout(entry.flushTimer);
      entry.flushTimer = null;
    }
    if (entry.stallTimer !== null) {
      clearTimeout(entry.stallTimer);
      entry.stallTimer = null;
    }
    for (const sub of entry.subs) {
      sub.closed = true;
      sub.wake?.();
    }
  }

  private async stop(entry: Entry): Promise<void> {
    entry.ended = true;
    entry.screen.dispose();
    this.wake(entry);
    await entry.handle.kill().catch(() => undefined);
  }

  private record(change: TerminalChange, entry: Entry): void {
    this.log.push({ seq: ++this.seq, change, terminal: this.snapshot(entry) });
    if (this.log.length > WATCH_LOG) {
      this.log.shift();
    }
    for (const wake of [...this.watchers]) {
      wake();
    }
  }

  private feed(entry: Entry, chunk: Uint8Array): void {
    const offset = entry.ring.append(chunk);
    entry.screen.write(chunk);
    for (const mark of entry.scanner.feed(chunk)) {
      entry.tracker.apply(mark);
    }
    entry.lineBreaks += countNewlines(chunk);
    entry.lastOutputAt = Date.now();
    if (entry.pending.length === 0) {
      entry.pendingOffset = offset;
    }
    entry.pending.push(chunk);
    entry.flushTimer ??= setTimeout(() => this.flush(entry), this.options.coalesceMs ?? TERMINAL_COALESCE_MS);
    this.wake(entry);
  }

  /** Send what is pending as one event per frame. */
  private flush(entry: Entry): void {
    if (entry.flushTimer !== null) {
      clearTimeout(entry.flushTimer);
      entry.flushTimer = null;
    }
    if (entry.pending.length === 0) {
      return;
    }
    const total = entry.pending.reduce((sum, chunk) => sum + chunk.length, 0);
    const data = new Uint8Array(total);
    let at = 0;
    for (const chunk of entry.pending) {
      data.set(chunk, at);
      at += chunk.length;
    }
    const offset = entry.pendingOffset;
    entry.pending = [];
    if (entry.subs.size === 0) {
      return;
    }
    let chars = 0;
    for (let from = 0; from < data.length; from += FRAME_BYTES) {
      const item = this.outputItem(offset + from, data.subarray(from, from + FRAME_BYTES));
      chars += this.charsOf(entry, item);
      this.push(entry, item);
    }
    this.account(entry, chars);
  }

  private outputItem(offset: number, data: Uint8Array): TerminalStreamItem {
    return { cursor: String(offset + data.length), event: { kind: TerminalEventKind.Output, dataB64: Buffer.from(data).toString("base64"), offset } };
  }

  private exitItem(entry: Entry): TerminalStreamItem {
    return { cursor: String(entry.ring.head), event: { kind: TerminalEventKind.Exit, exitCode: entry.view.exitCode, signal: null }, end: true };
  }

  private sizeOf(item: TerminalStreamItem): number {
    const event = item.event as { dataB64?: string } | null;
    return event?.dataB64?.length ?? 0;
  }

  private charsOf(entry: Entry, item: TerminalStreamItem): number {
    const event = item.event as { kind?: string; dataB64?: string } | null;
    return event?.kind === TerminalEventKind.Output && event.dataB64 !== undefined ? entry.decoder.decode(Buffer.from(event.dataB64, "base64"), { stream: true }).length : 0;
  }

  /** Give an item to every reader; a reader whose queue grows past two rings is lagging. */
  private push(entry: Entry, item: TerminalStreamItem): void {
    for (const sub of entry.subs) {
      if (sub.lagged) {
        continue;
      }
      sub.queue.push(item);
      sub.bytes += this.sizeOf(item);
      // base64 is a third larger than the bytes it holds
      if (sub.bytes > this.ringBytes * 2 * 1.4) {
        sub.lagged = true;
        sub.queue.length = 0;
        sub.bytes = 0;
      }
      sub.wake?.();
    }
  }

  private account(entry: Entry, chars: number): void {
    if (chars === 0 || entry.subs.size === 0) {
      return;
    }
    entry.unacked += chars;
    if (!entry.paused && entry.unacked > TERMINAL_PAUSE_ABOVE) {
      entry.paused = true;
      entry.handle.pause();
      this.armStall(entry);
    }
  }

  private armStall(entry: Entry): void {
    if (entry.stallTimer !== null) {
      clearTimeout(entry.stallTimer);
    }
    entry.stallTimer = setTimeout(() => {
      entry.stallTimer = null;
      if (!entry.paused) {
        return;
      }
      // nobody acks: the readers are given up on (they attach again from their offset), and the pty runs on
      for (const sub of entry.subs) {
        sub.lagged = true;
        sub.queue.length = 0;
        sub.bytes = 0;
        sub.wake?.();
      }
      entry.unacked = 0;
      this.resume(entry);
    }, this.options.stallMs ?? 10_000);
    entry.stallTimer.unref?.();
  }

  private resume(entry: Entry): void {
    if (entry.stallTimer !== null) {
      clearTimeout(entry.stallTimer);
      entry.stallTimer = null;
    }
    if (entry.paused) {
      entry.paused = false;
      entry.handle.resume();
    }
  }

  private exited(entry: Entry, code: number | null): void {
    // a terminal that was closed is gone: its readers end, they are not told of an exit
    if (entry.view.status === TerminalStatus.Exited || !this.entries.has(entry.view.id)) {
      return;
    }
    this.flush(entry);
    entry.view.status = TerminalStatus.Exited;
    entry.view.exitCode = code;
    entry.view.pid = null;
    this.resume(entry);
    this.push(entry, this.exitItem(entry));
    if (this.entries.has(entry.view.id)) {
      this.record(TerminalChange.Updated, entry);
    }
    this.wake(entry);
  }
}

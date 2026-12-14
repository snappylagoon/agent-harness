/**
 * OSC 633 shell-integration marks (docs/specs/DOCK_WORKSPACE_PLAN.md, D7.4). A shell that emits them tells the host where a command starts and ends:
 *
 *     ESC ] 633 ; A BEL        prompt start
 *     ESC ] 633 ; B BEL        prompt end (the command is typed)
 *     ESC ] 633 ; C BEL        pre-execution (the output starts)
 *     ESC ] 633 ; D ; <code> BEL   the command finished with an exit code
 *     ESC ] 633 ; E ; <line> BEL   the command line
 *
 * The terminator is BEL or ST (`ESC \`). `MarkScanner` finds the marks in the byte stream (a sequence may be split across chunks; any other OSC and
 * everything that is not an OSC is ignored; DCS is never looked at: ConPTY swallows it). Nothing is removed from the stream: clients and the line
 * reader already drop OSC. `CommandTracker` is the pure state machine over the marks.
 *
 *     phase     A         B         C         D(code)   E(line)
 *     idle      prompt    -         running   finished  (kept)
 *     prompt    prompt    input     running   finished  (kept)
 *     input     prompt    -         running   finished  (kept)
 *     running   prompt    -         running   finished  (kept)
 *     finished  prompt    -         running   finished  (kept)
 *
 * A `D` with no `C` before it still finishes a command (PowerShell has no pre-execution hook): its output start is then unknown (`startOffset` null).
 */

export const MarkKind = { PromptStart: "A", PromptEnd: "B", PreExecution: "C", CommandFinished: "D", CommandLine: "E" } as const;
export type MarkKind = (typeof MarkKind)[keyof typeof MarkKind];
const MARK_KINDS: ReadonlySet<string> = new Set(Object.values(MarkKind));

export type Mark = {
  readonly kind: MarkKind;
  /** What follows `kind;` (the exit code of a `D`, the line of an `E`); empty when none. */
  readonly param: string;
  /** The ring offset of the ESC that opens the sequence. */
  readonly start: number;
  /** The ring offset after its terminator. */
  readonly end: number;
};

/** A payload longer than this is not a mark (a title or a hyperlink): it is dropped without being kept. */
const MAX_PAYLOAD = 4096;
const ESC = 0x1b;
const BEL = 0x07;
const OSC_INTRO = 0x5d;
const ST_FINAL = 0x5c;

const ScanState = { Ground: "ground", Escape: "escape", Osc: "osc", OscEscape: "osc_escape" } as const;
type ScanState = (typeof ScanState)[keyof typeof ScanState];

export class MarkScanner {
  private state: ScanState = ScanState.Ground;
  private pos = 0;
  private start = 0;
  private payload: number[] = [];
  private overflow = false;

  /** The marks `chunk` completes, in order. Chunks must come in stream order, from offset 0. */
  feed(chunk: Uint8Array): Mark[] {
    const marks: Mark[] = [];
    for (const byte of chunk) {
      this.step(byte, marks);
      this.pos++;
    }
    return marks;
  }

  private open(): void {
    this.state = ScanState.Osc;
    this.payload = [];
    this.overflow = false;
  }

  private step(byte: number, marks: Mark[]): void {
    switch (this.state) {
      case ScanState.Ground:
        if (byte === ESC) {
          this.state = ScanState.Escape;
          this.start = this.pos;
        }
        return;
      case ScanState.Escape:
        if (byte === OSC_INTRO) {
          this.open();
        } else if (byte === ESC) {
          this.start = this.pos;
        } else {
          this.state = ScanState.Ground;
        }
        return;
      case ScanState.Osc:
        if (byte === BEL) {
          this.finish(marks);
        } else if (byte === ESC) {
          this.state = ScanState.OscEscape;
        } else if (this.payload.length < MAX_PAYLOAD) {
          this.payload.push(byte);
        } else {
          this.overflow = true;
        }
        return;
      case ScanState.OscEscape:
        if (byte === ST_FINAL) {
          this.finish(marks);
        } else if (byte === OSC_INTRO) {
          // ESC ] inside an OSC: the first one was cut off, a new one starts here
          this.start = this.pos - 1;
          this.open();
        } else {
          this.state = byte === ESC ? ScanState.Escape : ScanState.Ground;
          if (byte === ESC) {
            this.start = this.pos;
          }
        }
        return;
      default:
        return assertNever(this.state);
    }
  }

  private finish(marks: Mark[]): void {
    this.state = ScanState.Ground;
    if (this.overflow) {
      return;
    }
    const text = new TextDecoder().decode(Uint8Array.from(this.payload));
    const match = /^633;([A-Z])(?:;(.*))?$/s.exec(text);
    if (match !== null && MARK_KINDS.has(match[1] as string)) {
      marks.push({ kind: match[1] as MarkKind, param: match[2] ?? "", start: this.start, end: this.pos + 1 });
    }
  }
}

function assertNever(value: never): never {
  throw new Error(`unhandled scan state ${String(value)}`);
}

export const CommandPhase = { Idle: "idle", Prompt: "prompt", Input: "input", Running: "running", Finished: "finished" } as const;
export type CommandPhase = (typeof CommandPhase)[keyof typeof CommandPhase];

/** A command that finished: its output is the ring bytes from `startOffset` (null: unknown) to `endOffset`. */
export type FinishedCommand = {
  readonly startOffset: number | null;
  readonly endOffset: number;
  readonly exitCode: number | null;
  readonly commandLine: string | null;
};

export function parseExitCode(param: string): number | null {
  return /^-?\d+$/.test(param) ? Number.parseInt(param, 10) : null;
}

export class CommandTracker {
  private current: CommandPhase = CommandPhase.Idle;
  private outputStart: number | null = null;
  private line: string | null = null;
  private lastMark: FinishedCommand | null = null;
  private seenAny = false;

  get phase(): CommandPhase {
    return this.current;
  }

  /** Whether the shell ever sent a mark: the shell is integrated. */
  get seen(): boolean {
    return this.seenAny;
  }

  get last(): FinishedCommand | null {
    return this.lastMark;
  }

  apply(mark: Mark): void {
    this.seenAny = true;
    switch (mark.kind) {
      case MarkKind.PromptStart:
        this.current = CommandPhase.Prompt;
        this.outputStart = null;
        this.line = null;
        return;
      case MarkKind.PromptEnd:
        if (this.current === CommandPhase.Prompt) {
          this.current = CommandPhase.Input;
        }
        return;
      case MarkKind.PreExecution:
        this.current = CommandPhase.Running;
        this.outputStart = mark.end;
        return;
      case MarkKind.CommandFinished:
        this.current = CommandPhase.Finished;
        this.lastMark = { startOffset: this.outputStart, endOffset: mark.start, exitCode: parseExitCode(mark.param), commandLine: this.line };
        this.outputStart = null;
        return;
      case MarkKind.CommandLine:
        this.line = mark.param;
        return;
      default:
        return assertNever(mark.kind);
    }
  }
}

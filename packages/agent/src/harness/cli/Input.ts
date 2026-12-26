import type { Writable } from "node:stream";

/**
 * Lifecycle of the opt-in writable stdin transport.
 *
 * Open -> Ending: `end()` was called; accepted frames still flush before close.
 * Open/Ending -> Broken: a write or stream error happened, or the peer closed
 *   stdin before the caller ended it.
 * Open/Ending -> Aborted: the owning process was canceled or hit its deadline.
 * Ending -> Ended: all frames flushed and stdin closed normally.
 */
export const CliInputPhase = {
  Open: "open",
  Ending: "ending",
  Ended: "ended",
  Broken: "broken",
  Aborted: "aborted",
} as const;
export type CliInputPhase = (typeof CliInputPhase)[keyof typeof CliInputPhase];

export const CliInputFailureKind = {
  InvalidFrame: "invalid_frame",
  Ended: "ended",
  Broken: "broken",
  Aborted: "aborted",
} as const;
export type CliInputFailureKind = (typeof CliInputFailureKind)[keyof typeof CliInputFailureKind];

export type AiCliInputErrorOptions = {
  readonly cause?: unknown;
  readonly code?: string | null;
};

function codeOf(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return null;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

export class AiCliInputError extends Error {
  readonly kind: CliInputFailureKind;

  readonly code: string | null;

  constructor(kind: CliInputFailureKind, message: string, options: AiCliInputErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "AiCliInputError";
    this.kind = kind;
    this.code = options.code ?? codeOf(options.cause) ?? null;
  }
}

/** Why a frame cannot be sent, or null when it can. Every frame is exactly one line. */
export function cliInputFrameError(frame: unknown): AiCliInputError | null {
  if (typeof frame !== "string") {
    return new AiCliInputError(CliInputFailureKind.InvalidFrame, "a stdin frame must be a string");
  }
  if (frame.includes("\n") || frame.includes("\r")) {
    return new AiCliInputError(CliInputFailureKind.InvalidFrame, "a stdin frame must not contain a line break");
  }
  return null;
}

export function assertCliInputFrame(frame: unknown): asserts frame is string {
  const problem = cliInputFrameError(frame);
  if (problem !== null) {
    throw problem;
  }
}

/** The handle given to an opt-in writable stdin caller. */
export interface AiCliInput {
  readonly phase: CliInputPhase;

  /** The first transport failure, or null. Caller misuse (writing after end) is not a transport failure. */
  readonly failure: AiCliInputError | null;

  /** Send one newline-delimited frame. Resolves once the frame is written; rejects with an `AiCliInputError`. */
  write(frame: string): Promise<void>;

  /** Flush accepted frames and close stdin. Idempotent and never rejects. */
  end(): Promise<void>;
}

type Pending = {
  readonly frame: string;
  readonly resolve: () => void;
  readonly reject: (error: AiCliInputError) => void;
};

type Active = {
  readonly entry: Pending;
  callback: boolean;
  backpressured: boolean;
  drained: boolean;
};

/**
 * Writes newline-delimited frames to a child's stdin in call order, one stream
 * write at a time, waiting for backpressure to drain before the next frame.
 * It never writes after `end()` or a failure and settles every pending write
 * when the stream errors, closes or the owner cancels it.
 */
export class CliInput implements AiCliInput {
  private state: CliInputPhase = CliInputPhase.Open;

  private failureError: AiCliInputError | null = null;

  private readonly queue: Pending[] = [];

  private active: Active | null = null;

  private readonly stream: Writable;

  private endPromise: Promise<void> | null = null;

  private settleEnd: (() => void) | null = null;

  private readonly onDrainListener = (): void => this.onDrain();

  private readonly onErrorListener = (error: Error): void => this.fail(error);

  private readonly onFinishListener = (): void => this.finishEnd();

  private readonly onCloseListener = (): void => this.onClose();

  constructor(stream: Writable) {
    this.stream = stream;
    stream.on("drain", this.onDrainListener);
    stream.on("error", this.onErrorListener);
    stream.on("finish", this.onFinishListener);
    stream.on("close", this.onCloseListener);
  }

  get phase(): CliInputPhase {
    return this.state;
  }

  get failure(): AiCliInputError | null {
    return this.failureError;
  }

  write(frame: string): Promise<void> {
    const problem = cliInputFrameError(frame);
    if (problem !== null) {
      return Promise.reject(problem);
    }
    if (this.state !== CliInputPhase.Open) {
      return Promise.reject(this.rejection());
    }
    return new Promise<void>((resolve, reject) => {
      this.queue.push({ frame, resolve, reject });
      this.pump();
    });
  }

  end(): Promise<void> {
    if (this.endPromise === null) {
      this.endPromise = new Promise<void>((resolve) => {
        this.settleEnd = resolve;
      });
    }
    if (this.state === CliInputPhase.Open) {
      this.state = CliInputPhase.Ending;
      this.pump();
    } else if (this.state !== CliInputPhase.Ending) {
      this.settle();
    }
    return this.endPromise;
  }

  /** Reject pending writes and stop accepting frames because the owning process was canceled. */
  abort(message = "stdin closed because the process was canceled"): void {
    if (this.state === CliInputPhase.Ended || this.state === CliInputPhase.Broken || this.state === CliInputPhase.Aborted) {
      this.settle();
      return;
    }
    this.state = CliInputPhase.Aborted;
    this.failureError = new AiCliInputError(CliInputFailureKind.Aborted, message);
    this.rejectPending(this.failureError);
    this.settle();
    this.destroyStream();
  }

  /** Settle the transport once the owning process has ended. */
  dispose(): void {
    if (this.state === CliInputPhase.Open) {
      this.fail(new AiCliInputError(CliInputFailureKind.Broken, "stdin closed because the process ended", { code: "ERR_STREAM_PREMATURE_CLOSE" }));
    } else if (this.state === CliInputPhase.Ending) {
      if (this.active !== null || this.queue.length > 0) {
        this.fail(
          new AiCliInputError(CliInputFailureKind.Broken, "stdin closed before every accepted frame was written", {
            code: "ERR_STREAM_PREMATURE_CLOSE",
          }),
        );
      } else {
        this.finishEnd();
      }
    }
    this.settle();
    this.destroyStream();
  }

  private rejection(): AiCliInputError {
    if (this.failureError !== null) {
      return this.failureError;
    }
    return new AiCliInputError(CliInputFailureKind.Ended, "stdin is closed for writing");
  }

  private settle(): void {
    const done = this.settleEnd;
    this.settleEnd = null;
    done?.();
  }

  private rejectPending(error: AiCliInputError): void {
    const active = this.active;
    this.active = null;
    active?.entry.reject(error);
    for (const entry of this.queue.splice(0)) {
      entry.reject(error);
    }
  }

  private fail(cause: unknown, message = "writing to stdin failed"): void {
    if (this.state === CliInputPhase.Ended || this.state === CliInputPhase.Broken || this.state === CliInputPhase.Aborted) {
      return;
    }
    const error = cause instanceof AiCliInputError ? cause : new AiCliInputError(CliInputFailureKind.Broken, message, { cause });
    this.state = CliInputPhase.Broken;
    this.failureError = error;
    this.rejectPending(error);
    this.settle();
    this.destroyStream();
  }

  private destroyStream(): void {
    if (this.stream.destroyed) {
      return;
    }
    try {
      this.stream.destroy();
    } catch {
      // The stream is already unusable; pending writes were settled above.
    }
  }

  private pump(): void {
    if (this.active !== null) {
      return;
    }
    if (this.state !== CliInputPhase.Open && this.state !== CliInputPhase.Ending) {
      return;
    }
    const entry = this.queue.shift();
    if (entry === undefined) {
      if (this.state === CliInputPhase.Ending) {
        this.closeStream();
      }
      return;
    }
    const active: Active = { entry, callback: false, backpressured: true, drained: false };
    this.active = active;
    let accepted: boolean;
    try {
      accepted = this.stream.write(`${entry.frame}\n`, (error?: Error | null) => this.onWritten(active, error ?? null));
    } catch (error) {
      this.fail(error);
      return;
    }
    active.backpressured = !accepted;
    if (accepted) {
      active.drained = true;
    }
    this.completeIfReady(active);
  }

  private onWritten(active: Active, error: Error | null): void {
    if (this.active !== active) {
      return;
    }
    if (error !== null) {
      this.fail(error);
      return;
    }
    active.callback = true;
    this.completeIfReady(active);
  }

  private onDrain(): void {
    const active = this.active;
    if (active === null || !active.backpressured) {
      return;
    }
    active.drained = true;
    this.completeIfReady(active);
  }

  private completeIfReady(active: Active): void {
    if (this.active !== active || !active.callback) {
      return;
    }
    if (active.backpressured && !active.drained) {
      return;
    }
    this.active = null;
    active.entry.resolve();
    this.pump();
  }

  private closeStream(): void {
    const stream = this.stream;
    if (stream.destroyed) {
      this.finishEnd();
      return;
    }
    if (stream.writableEnded) {
      return;
    }
    try {
      stream.end();
    } catch (error) {
      this.fail(error);
      return;
    }
    if (stream.writableFinished) {
      this.finishEnd();
    }
  }

  private finishEnd(): void {
    if (this.state !== CliInputPhase.Ending) {
      return;
    }
    this.state = CliInputPhase.Ended;
    this.settle();
  }

  private onClose(): void {
    if (this.state === CliInputPhase.Ending) {
      if (this.active !== null || this.queue.length > 0) {
        this.fail(
          new AiCliInputError(CliInputFailureKind.Broken, "stdin closed before every accepted frame was written", {
            code: "ERR_STREAM_PREMATURE_CLOSE",
          }),
        );
      } else {
        this.finishEnd();
      }
      return;
    }
    if (this.state !== CliInputPhase.Open) {
      return;
    }
    this.fail(
      new AiCliInputError(CliInputFailureKind.Broken, "stdin closed before the input was ended", { code: "ERR_STREAM_PREMATURE_CLOSE" }),
    );
  }
}

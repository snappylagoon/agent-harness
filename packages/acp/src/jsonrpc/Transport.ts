/**
 * The generic duplex an `AcpConnection` runs on. `write` takes one serialized frame WITHOUT the
 * trailing newline; the duplex adds it. `onData` receives raw text chunks (any split).
 */
export interface AcpDuplex {
  write(line: string): void;
  onData(handler: (chunk: string) => void): void;
  onClose(handler: () => void): void;
  close(): void;
}

export interface CreateAcpPipePairOptions {
  /** Deliver data in pieces of this many characters (tests partial frames). */
  chunkSize?: number;
}

class PipeEnd implements AcpDuplex {
  other!: PipeEnd;
  closed = false;
  private dataHandler: ((chunk: string) => void) | undefined;
  private closeHandlers: Array<() => void> = [];
  private backlog: string[] = [];
  private closeNotified = false;

  constructor(private readonly chunkSize: number | undefined) {}

  write(line: string): void {
    if (this.closed) throw new Error("pipe is closed");
    this.other.receive(`${line}\n`);
  }

  onData(handler: (chunk: string) => void): void {
    this.dataHandler = handler;
    const queued = this.backlog;
    this.backlog = [];
    for (const c of queued) handler(c);
  }

  onClose(handler: () => void): void {
    this.closeHandlers.push(handler);
    if (this.closeNotified) queueMicrotask(handler);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.notifyClosed();
    this.other.remoteClosed();
  }

  remoteClosed(): void {
    this.closed = true;
    this.notifyClosed();
  }

  receive(text: string): void {
    const pieces: string[] = [];
    const size = this.chunkSize;
    if (size && size > 0) for (let i = 0; i < text.length; i += size) pieces.push(text.slice(i, i + size));
    else pieces.push(text);
    for (const piece of pieces) {
      queueMicrotask(() => {
        if (this.dataHandler) this.dataHandler(piece);
        else this.backlog.push(piece);
      });
    }
  }

  private notifyClosed(): void {
    if (this.closeNotified) return;
    this.closeNotified = true;
    // After pending data microtasks, so a reply written just before close is still delivered.
    queueMicrotask(() => queueMicrotask(() => this.closeHandlers.forEach((h) => h())));
  }
}

/** Two connected in-memory duplex ends. What one writes, the other reads. Closing one closes both. */
export function createAcpPipePair(options: CreateAcpPipePairOptions = {}): [AcpDuplex, AcpDuplex] {
  const a = new PipeEnd(options.chunkSize);
  const b = new PipeEnd(options.chunkSize);
  a.other = b;
  b.other = a;
  return [a, b];
}

/** The part of a Bun child process (`Bun.spawn` with piped stdin and stdout) the duplex needs. */
export interface BunChildLike {
  stdin: { write(data: string): unknown; flush?(): unknown; end?(): unknown };
  stdout: ReadableStream<Uint8Array>;
  exited: Promise<unknown>;
  kill?(): void;
}

/**
 * Wrap a Bun child process. `close` ends stdin and calls `killChild` (if given). The owner of the
 * child decides how to kill it (on Windows: `taskkill /T /F`); this helper never spawns.
 */
export function acpDuplexFromBunChild(child: BunChildLike, killChild?: () => void): AcpDuplex {
  let dataHandler: ((chunk: string) => void) | undefined;
  const closeHandlers: Array<() => void> = [];
  let closed = false;
  const notifyClosed = () => {
    if (closed) return;
    closed = true;
    closeHandlers.forEach((h) => h());
  };
  const decoder = new TextDecoder();
  void (async () => {
    try {
      const reader = child.stdout.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        dataHandler?.(decoder.decode(value, { stream: true }));
      }
    } catch {
      // a broken pipe ends the stream
    }
    notifyClosed();
  })();
  void child.exited.then(() => undefined, () => undefined);
  return {
    write(line) {
      if (closed) throw new Error("child process stdio is closed");
      child.stdin.write(`${line}\n`);
      child.stdin.flush?.();
    },
    onData(handler) {
      dataHandler = handler;
    },
    onClose(handler) {
      closeHandlers.push(handler);
    },
    close() {
      try {
        child.stdin.end?.();
      } catch {
        // already closed
      }
      killChild?.();
      notifyClosed();
    },
  };
}

/** The part of a Node-style readable the duplex needs. */
export interface NodeReadableLike {
  setEncoding?(encoding: string): unknown;
  on(event: "data", listener: (chunk: string | Uint8Array) => void): unknown;
  on(event: "close" | "end", listener: () => void): unknown;
}
/** The part of a Node-style writable the duplex needs. */
export interface NodeWritableLike {
  write(data: string): unknown;
  end?(): unknown;
}

/** Wrap Node-style streams (for example `process.stdin` and `process.stdout` of `agha acp`). */
export function acpDuplexFromNodeStreams(readable: NodeReadableLike, writable: NodeWritableLike): AcpDuplex {
  const closeHandlers: Array<() => void> = [];
  let closed = false;
  const notifyClosed = () => {
    if (closed) return;
    closed = true;
    closeHandlers.forEach((h) => h());
  };
  readable.setEncoding?.("utf8");
  readable.on("close", notifyClosed);
  readable.on("end", notifyClosed);
  const decoder = new TextDecoder();
  return {
    write(line) {
      if (closed) throw new Error("stream is closed");
      writable.write(`${line}\n`);
    },
    onData(handler) {
      readable.on("data", (chunk) => handler(typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true })));
    },
    onClose(handler) {
      closeHandlers.push(handler);
    },
    close() {
      try {
        writable.end?.();
      } catch {
        // already closed
      }
      notifyClosed();
    },
  };
}

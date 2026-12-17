import type { AgentClient, AiClient } from "@agent-harness/client-sdk";

import type { Settings } from "./Settings";

/** What a connection gives a command: the client and how to let go of it. */
/** `ai` is the model API client; a connection without a server (`--local`) has none. */
export type Connection = { readonly client: AgentClient; readonly ai?: AiClient; close(): Promise<void> };

/** Everything the program touches outside itself, so a test can inject it. */
export type Io = {
  stdout(text: string): void;
  stderr(text: string): void;
  /** One line from standard input without its newline, `null` at the end of input. `prompt` is shown on standard error first. */
  readLine(prompt?: string): Promise<string | null>;
  /** All of standard input (`run -`), `null` when it is a terminal. */
  readAll(): Promise<string | null>;
  /** Standard input as a byte stream, for the one command that owns it (`acp`). Absent: the command refuses to run. */
  readonly stdin?: AsyncIterable<Uint8Array>;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
  /** Standard input is a terminal: a person is there to answer. */
  readonly interactive: boolean;
  /** Standard output is a terminal (binary data is refused there). Absent: not a terminal. */
  readonly stdoutIsTty?: boolean;
  /** Writes raw bytes to standard output; absent: they are decoded as text and go through `stdout`. */
  stdoutBytes?(data: Uint8Array): void;
  /** Fires on Ctrl+C. */
  readonly signal?: AbortSignal;
  /** After Ctrl+C canceled one turn of `chat`: a fresh `signal`, so the next Ctrl+C is a new interrupt. */
  rearm?(): void;
  /** Replaces the real connection (tests hand over a fake client). */
  connect?(settings: Settings): Promise<Connection>;
};

/** One line reader over a stream, shared by every prompt of the run (a prompt must not lose the lines after it). */
function lineReader(stream: AsyncIterable<Uint8Array>): () => Promise<string | null> {
  const iterator = stream[Symbol.asyncIterator]();
  const decoder = new TextDecoder();
  let buffer = "";
  let ended = false;
  return async () => {
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        return line;
      }
      if (ended) {
        const rest = buffer;
        buffer = "";
        return rest === "" ? null : rest;
      }
      const next = await iterator.next();
      if (next.done === true) {
        ended = true;
      } else {
        buffer += decoder.decode(next.value, { stream: true });
      }
    }
  };
}

/** The real standard streams and environment. */
export function processIo(interrupt?: { readonly signal: AbortSignal; rearm(): void }): Io {
  const next = lineReader(process.stdin as unknown as AsyncIterable<Uint8Array>);
  const io: Io = {
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
    async readLine(prompt) {
      if (prompt !== undefined) {
        process.stderr.write(prompt);
      }
      return next();
    },
    async readAll() {
      if (process.stdin.isTTY === true) {
        return null;
      }
      const lines: string[] = [];
      for (let line = await next(); line !== null; line = await next()) {
        lines.push(line);
      }
      return lines.join("\n");
    },
    stdin: process.stdin as unknown as AsyncIterable<Uint8Array>,
    env: process.env,
    platform: process.platform,
    interactive: process.stdin.isTTY === true,
    stdoutIsTty: process.stdout.isTTY === true,
    stdoutBytes: (data) => void process.stdout.write(data),
  };
  if (interrupt !== undefined) {
    // a getter, not a copy: `rearm` swaps the signal under it
    Object.defineProperty(io, "signal", { get: () => interrupt.signal, enumerable: true });
    io.rearm = () => interrupt.rearm();
  }
  return io;
}

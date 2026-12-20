import type { AgentClient, AiClient } from "@agent-harness/client-sdk";

import type { Settings } from "./Settings";

export type Connection = { readonly client: AgentClient; readonly ai?: AiClient; close(): Promise<void> };

export type Io = {
  stdout(text: string): void;
  stderr(text: string): void;
  readLine(prompt?: string): Promise<string | null>;
  readAll(): Promise<string | null>;
  readonly stdin?: AsyncIterable<Uint8Array>;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
  readonly interactive: boolean;
  readonly stdoutIsTty?: boolean;
  stdoutBytes?(data: Uint8Array): void;
  readonly signal?: AbortSignal;
  rearm?(): void;
  connect?(settings: Settings): Promise<Connection>;
};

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
    Object.defineProperty(io, "signal", { get: () => interrupt.signal, enumerable: true });
    io.rearm = () => interrupt.rearm();
  }
  return io;
}

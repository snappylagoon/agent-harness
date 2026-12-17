import { classifyMessage, FrameErrorKind, type FrameEvent } from "./Messages.ts";

/**
 * Newline-delimited JSON framer. Feed it text chunks; it returns one event per complete line.
 * Tolerates CRLF, empty lines, partial frames and several frames per chunk. A bad line
 * becomes an error event and never stops the stream.
 */
export class NdjsonFramer {
  private buffer = "";

  /** `headerOptional`: frames without `"jsonrpc": "2.0"` are read (Codex's app-server omits it). */
  constructor(private readonly options: { headerOptional?: boolean } = {}) {}

  push(chunk: string): FrameEvent[] {
    this.buffer += chunk;
    const events: FrameEvent[] = [];
    let start = 0;
    for (let nl = this.buffer.indexOf("\n", start); nl !== -1; nl = this.buffer.indexOf("\n", start)) {
      const raw = this.buffer.slice(start, nl);
      start = nl + 1;
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (line.trim() === "") continue;
      events.push(decodeLine(line, this.options));
    }
    this.buffer = this.buffer.slice(start);
    return events;
  }

  /** Text received after the last newline (a frame not complete yet). */
  pending(): string {
    return this.buffer;
  }
}

export function decodeLine(line: string, options: { headerOptional?: boolean } = {}): FrameEvent {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (e) {
    return { ok: false, error: { kind: FrameErrorKind.Parse, line, detail: e instanceof Error ? e.message : String(e) } };
  }
  return classifyMessage(value, line, options);
}

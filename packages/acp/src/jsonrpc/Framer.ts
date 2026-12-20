import { classifyMessage, FrameErrorKind, type FrameEvent } from "./Messages.ts";

export class NdjsonFramer {
  private buffer = "";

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

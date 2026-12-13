/**
 * Lines out of chunks: what a process prints arrives in pieces of any size, and a line is only whole at its newline.
 *
 * `LineFramer.feed` takes a chunk and returns the lines it completed; `finish` returns what is left when the stream ends,
 * a final line with no newline. `\r\n` and `\n` both end a line, a multi-byte character split across two chunks is kept
 * whole, and a line longer than the limit is refused rather than buffered without end.
 */

/** A line grew past the limit with no newline: a process that is not speaking lines. */
export class AiLineTooLong extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiLineTooLong";
  }
}

export class LineFramer {
  private readonly decoder = new TextDecoder("utf-8", { fatal: false });

  private pending = "";

  private readonly max: number;

  constructor(options: { maxLine?: number } = {}) {
    this.max = options.maxLine ?? 1_000_000;
  }

  /** The lines `chunk` completes, without their line endings. */
  feed(chunk: Uint8Array): string[] {
    this.pending += this.decoder.decode(chunk, { stream: true });
    const parts = this.pending.split("\n");
    this.pending = parts.pop() ?? "";
    if (this.pending.length > this.max || parts.some((line) => line.length > this.max)) {
      throw new AiLineTooLong(`a line is longer than ${this.max} characters`);
    }
    return parts.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  }

  /** What the stream ended on, when it did not end on a newline. */
  finish(): string | null {
    this.pending += this.decoder.decode();
    const rest = this.pending.endsWith("\r") ? this.pending.slice(0, -1) : this.pending;
    this.pending = "";
    return rest.length > 0 ? rest : null;
  }
}

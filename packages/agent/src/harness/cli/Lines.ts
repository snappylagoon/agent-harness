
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

  feed(chunk: Uint8Array): string[] {
    this.pending += this.decoder.decode(chunk, { stream: true });
    const parts = this.pending.split("\n");
    this.pending = parts.pop() ?? "";
    if (this.pending.length > this.max || parts.some((line) => line.length > this.max)) {
      throw new AiLineTooLong(`a line is longer than ${this.max} characters`);
    }
    return parts.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  }

  finish(): string | null {
    this.pending += this.decoder.decode();
    const rest = this.pending.endsWith("\r") ? this.pending.slice(0, -1) : this.pending;
    this.pending = "";
    return rest.length > 0 ? rest : null;
  }
}

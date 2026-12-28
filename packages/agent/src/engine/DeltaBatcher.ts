
import type { AiStreamEvent } from "@agent-harness/core/Authoring";

type Joinable = Extract<AiStreamEvent, { kind: "text" | "reasoning" }>;

export const DELTA_FLUSH_MS = 75;
export const DELTA_MAX_CHARS = 2048;

type Piece = { readonly kind: "text" | "reasoning"; readonly index: number; text: string };

export class DeltaBatcher {
  private buffer: Piece | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sent: Promise<void> = Promise.resolve();
  private failure: { readonly error: unknown } | null = null;

  constructor(
    private readonly send: (kind: "text" | "reasoning", index: number, text: string) => Promise<void>,
    private readonly flushMs: number = DELTA_FLUSH_MS,
    private readonly maxChars: number = DELTA_MAX_CHARS,
  ) {}

  async add(kind: "text" | "reasoning", index: number, text: string): Promise<void> {
    this.check();
    if (text === "") {
      return;
    }
    if (this.buffer !== null && (this.buffer.kind !== kind || this.buffer.index !== index)) {
      this.flush();
    }
    if (this.buffer === null) {
      this.buffer = { kind, index, text };
      this.timer = setTimeout(() => this.flush(), this.flushMs);
    } else {
      this.buffer.text += text;
    }
    if (this.buffer.text.length >= this.maxChars) {
      this.flush();
    }
  }

  async settle(): Promise<void> {
    this.flush();
    await this.sent;
    this.check();
  }

  async close(): Promise<void> {
    this.flush();
    await this.sent;
  }

  static joins(event: AiStreamEvent): event is Joinable {
    const reasoning = event as { readonly kind?: string; readonly signature?: string | null; readonly redactedData?: string | null };
    return reasoning.kind === "text" || (reasoning.kind === "reasoning" && (reasoning.signature ?? null) === null && (reasoning.redactedData ?? null) === null);
  }

  private check(): void {
    if (this.failure !== null) {
      const { error } = this.failure;
      this.failure = null;
      throw error;
    }
  }

  private flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const piece = this.buffer;
    this.buffer = null;
    if (piece === null) {
      return;
    }
    this.sent = this.sent.then(async () => {
      if (this.failure !== null) {
        return;
      }
      try {
        await this.send(piece.kind, piece.index, piece.text);
      } catch (error) {
        this.failure = { error };
      }
    });
  }
}

/**
 * `DeltaBatcher`: joins the text and reasoning pieces of one stream into larger `model.delta` events.
 *
 * A model streams many small pieces (a few characters each). Each one made an event: stamped, validated, delivered one at a
 * time through the emitter's lock to every sink. A batch has the same text in far fewer events.
 *
 * | State    | Event                                         | Next / action |
 * |----------|-----------------------------------------------|---------------|
 * | empty    | a piece                                       | `buffered`, and the flush timer starts |
 * | buffered | a piece of the same kind and index            | `buffered`: the text is appended |
 * | buffered | a piece of another kind or index              | the buffer is sent, then `buffered` with the piece |
 * | buffered | the buffer reaches `maxChars`                 | sent, `empty` |
 * | buffered | the timer fires (`flushMs` after the first piece) | sent, `empty` |
 * | buffered | any other event (a tool call start, a stop)   | the buffer is sent first, then that event |
 * | any      | `close` (the stream ended, or failed)         | sent, `empty`, timer cleared |
 *
 * Order is kept: a send is chained after the one before it, and the buffer is taken at once, so a later piece cannot pass an
 * earlier one. The text is the same, only cut in other places. A failure of a send surfaces at the next call.
 */

import type { AiStreamEvent } from "@agent-harness/core";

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
    /** Sends one batch as one event: it is given a text or reasoning delta with the joined text. */
    private readonly send: (kind: "text" | "reasoning", index: number, text: string) => Promise<void>,
    private readonly flushMs: number = DELTA_FLUSH_MS,
    private readonly maxChars: number = DELTA_MAX_CHARS,
  ) {}

  /** A piece of text or reasoning. */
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

  /** Send what is buffered, and wait until everything sent so far was delivered. Call before any other event of the stream. */
  async settle(): Promise<void> {
    this.flush();
    await this.sent;
    this.check();
  }

  /** The stream is over: send the rest and stop the timer. Never throws, so it can run in `finally`. */
  async close(): Promise<void> {
    this.flush();
    await this.sent;
  }

  /** Whether the delta is one the batcher joins: plain text, or reasoning with no signature or redacted data. */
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

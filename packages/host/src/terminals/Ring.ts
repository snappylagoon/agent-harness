/**
 * The replay ring of a terminal: the newest bytes of its output (about 1 MB), each with its byte offset. An offset is the number of bytes the
 * pty ever wrote before it, so a client keeps one number and asks for what follows. What fell out of the ring is a gap, never an error.
 */

export type RingRead = {
  /** The oldest offset the ring still has. */
  readonly floor: number;
  /** The offset after the newest byte. */
  readonly head: number;
  /** True when `after` was older than `floor`: bytes were lost. */
  readonly gap: boolean;
  /** The bytes from `max(after, floor)` to `head`, whole chunks as they were written (the first one may be cut). */
  readonly chunks: readonly { readonly offset: number; readonly data: Uint8Array }[];
};

export class Ring {
  private chunks: { offset: number; data: Uint8Array }[] = [];
  private kept = 0;
  private written = 0;

  constructor(private readonly capacity: number) {}

  get head(): number {
    return this.written;
  }

  get floor(): number {
    return this.chunks[0]?.offset ?? this.written;
  }

  append(data: Uint8Array): number {
    const offset = this.written;
    if (data.length === 0) {
      return offset;
    }
    this.chunks.push({ offset, data });
    this.kept += data.length;
    this.written += data.length;
    while (this.kept > this.capacity && this.chunks.length > 1) {
      this.kept -= this.chunks.shift()?.data.length ?? 0;
    }
    return offset;
  }

  /** What follows `after` (an offset from the future is the head: nothing). */
  read(after: number): RingRead {
    const floor = this.floor;
    const from = Math.min(Math.max(after, floor), this.written);
    const chunks: { offset: number; data: Uint8Array }[] = [];
    for (const chunk of this.chunks) {
      const end = chunk.offset + chunk.data.length;
      if (end <= from) {
        continue;
      }
      chunks.push(from > chunk.offset ? { offset: from, data: chunk.data.subarray(from - chunk.offset) } : chunk);
    }
    return { floor, head: this.written, gap: after < floor, chunks };
  }
}

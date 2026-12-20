
export type RingRead = {
  readonly floor: number;
  readonly head: number;
  readonly gap: boolean;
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

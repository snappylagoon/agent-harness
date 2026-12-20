
export const OPEN = "<thinking>";
export const CLOSE = "</thinking>";
const HOLD = CLOSE.length - 1;
const TAGGED = /<thinking>[\s\S]*?(?:<\/thinking>|$)/g;

export type Piece = readonly ["text" | "reasoning", string];

export class ThinkingSplitter {
  private pending = "";
  private inside = false;

  feed(text: string): Piece[] {
    this.pending += text;
    const out: Piece[] = [];
    for (;;) {
      const tag = this.inside ? CLOSE : OPEN;
      const at = this.pending.indexOf(tag);
      if (at >= 0) {
        this.emit(out, this.pending.slice(0, at));
        this.pending = this.pending.slice(at + tag.length);
        this.inside = !this.inside;
        continue;
      }
      const safe = Math.max(0, this.pending.length - HOLD);
      this.emit(out, this.pending.slice(0, safe));
      this.pending = this.pending.slice(safe);
      return out;
    }
  }

  flush(): Piece[] {
    const out: Piece[] = [];
    this.emit(out, this.pending);
    this.pending = "";
    return out;
  }

  private emit(out: Piece[], chunk: string): void {
    if (chunk) {
      out.push([this.inside ? "reasoning" : "text", chunk]);
    }
  }
}

export function withoutThinking(text: string): string {
  return text.replace(TAGGED, "").trim();
}

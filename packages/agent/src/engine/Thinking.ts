/**
 * `<thinking>...</thinking>` in a model's text, told apart from its answer (`generation.thinkingTags`).
 *
 * Some models think out loud in tags instead of in a reasoning block. With `thinkingTags` on, the loop's live view
 * splits them: what is inside the tags streams as reasoning deltas, the rest as text. The transcript is not changed: the
 * model's message is kept as it was written (a reasoning block is replayed verbatim with its signature, and a made-up one
 * would not be), so the cache prefix and the record stay true; `withoutThinking` gives the answer without them.
 *
 * A tag can arrive split across deltas, so the splitter holds back the few characters that could still be the start of
 * one, and `flush` gives them up when the text ends (before a tool call, at the end of the stream).
 */

export const OPEN = "<thinking>";
export const CLOSE = "</thinking>";
// the longest prefix of a tag a delta can end with
const HOLD = CLOSE.length - 1;
const TAGGED = /<thinking>[\s\S]*?(?:<\/thinking>|$)/g;

export type Piece = readonly ["text" | "reasoning", string];

/** Text deltas in, (`text` | `reasoning`, chunk) pieces out, in order; one per model call. */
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

/** `text` with every `<thinking>` block removed (an unclosed one to the end), as the answer a person reads. */
export function withoutThinking(text: string): string {
  return text.replace(TAGGED, "").trim();
}

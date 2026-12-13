/**
 * The text of a terminal for a reader that is not a screen (the agent's `terminal_read` in stream mode): the raw bytes of the ring without
 * the escape sequences, split into logical lines. Colours, cursor moves, bracketed-paste markers and OSC titles are dropped; a carriage return
 * or a backspace overwrites what the line had (a progress bar that redraws itself is one line, its last state). It is a reading aid, not an
 * emulator: the screen read (`Screen.ts`) is the exact one.
 */

const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g;
const STRING_SEQUENCE = /\x1b[PX^_][^\x1b]*(?:\x1b\\)?/g;
const CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const SHORT_ESCAPE = /\x1b[ -/]*[0-~]/g;
const CONTROL = /[\x00-\x07\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g;

/** `text` without its escape sequences and control characters; `\n`, `\r`, `\b` and `\t` stay (see `renderLine`). */
export function stripEscapes(text: string): string {
  return text.replace(OSC, "").replace(STRING_SEQUENCE, "").replace(CSI, "").replace(SHORT_ESCAPE, "").replace(CONTROL, "");
}

/** One physical line as the screen would show it after `\r` (back to column 0) and `\b` (one column back) overwrote it. */
export function renderLine(line: string): string {
  if (!line.includes("\r") && !line.includes("\b")) {
    return line.trimEnd();
  }
  const cells: string[] = [];
  let at = 0;
  for (const char of line) {
    if (char === "\r") {
      at = 0;
    } else if (char === "\b") {
      at = Math.max(0, at - 1);
    } else {
      cells[at++] = char;
    }
  }
  return cells.join("").trimEnd();
}

/** The logical lines of `text` (escapes stripped, overwrites applied). The last one is the line still being written: empty after a final newline. */
export function logicalLines(text: string): string[] {
  return stripEscapes(text)
    .split("\n")
    .map((line) => renderLine(line));
}

/** How many `\n` a chunk of bytes holds: the registry counts them as the output arrives, so line numbers survive the ring dropping bytes. */
export function countNewlines(chunk: Uint8Array): number {
  let count = 0;
  for (const byte of chunk) {
    if (byte === 0x0a) {
      count++;
    }
  }
  return count;
}

export type LineWindow = {
  readonly lines: string[];
  /** The next `afterLine`: the number of the line after the last one returned, or the number of the unfinished last line when it was returned. */
  readonly nextLine: number;
  readonly truncated: boolean;
};

/**
 * The lines after `afterLine` out of the ring's text. `firstLine` is the number of the first line of `text` (lines count from the start of the
 * terminal); `cut` says the ring dropped bytes before `text`, so its first line may be a stub and is skipped. The unfinished last line is
 * returned when it has text, and `nextLine` then points at it, so the next read gives it again, complete.
 */
export function readLineWindow(text: string, firstLine: number, cut: boolean, afterLine: number, maxLines: number): LineWindow {
  let all = logicalLines(text);
  let base = firstLine;
  if (cut && all.length > 1) {
    all = all.slice(1);
    base += 1;
  }
  const unfinished = all[all.length - 1] !== "";
  const visible = unfinished ? all.length : all.length - 1;
  const start = Math.min(Math.max(afterLine - base, 0), visible);
  const stop = Math.min(visible, start + Math.max(1, maxLines));
  const nextLine = unfinished && stop === all.length ? base + all.length - 1 : base + stop;
  return { lines: all.slice(start, stop), nextLine, truncated: afterLine < base };
}

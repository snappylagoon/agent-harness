
const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g;
const STRING_SEQUENCE = /\x1b[PX^_][^\x1b]*(?:\x1b\\)?/g;
const CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const SHORT_ESCAPE = /\x1b[ -/]*[0-~]/g;
const CONTROL = /[\x00-\x07\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g;

export function stripEscapes(text: string): string {
  return text.replace(OSC, "").replace(STRING_SEQUENCE, "").replace(CSI, "").replace(SHORT_ESCAPE, "").replace(CONTROL, "");
}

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

export function logicalLines(text: string): string[] {
  return stripEscapes(text)
    .split("\n")
    .map((line) => renderLine(line));
}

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
  readonly nextLine: number;
  readonly truncated: boolean;
};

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

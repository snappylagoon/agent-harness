import { describe, expect, test } from "bun:test";

import { countNewlines, logicalLines, readLineWindow, renderLine, stripEscapes } from "@agent-harness/host/terminals/Lines";

// The text of a terminal for a reader that is not a screen: escapes out, overwrites applied, lines numbered from the start.

describe("stripEscapes", () => {
  test.each([
    ["colours", "\x1b[31mred\x1b[0m and \x1b[1;38;5;208mbold\x1b[m", "red and bold"],
    ["cursor moves and erase", "a\x1b[2Kb\x1b[1A\x1b[10;5Hc\x1b[?25l", "abc"],
    ["bracketed paste", "\x1b[?2004hls\x1b[200~pasted\x1b[201~\x1b[?2004l", "lspasted"],
    ["an OSC title ended by BEL", "\x1b]0;user@host: ~\x07prompt$ ", "prompt$ "],
    ["an OSC title ended by ST", "\x1b]2;title\x1b\\prompt$ ", "prompt$ "],
    ["a charset switch", "\x1b(Btext\x1b=", "text"],
    ["control characters", "a\x00b\x07c", "abc"],
  ])("%s", (_name, input, expected) => {
    expect(stripEscapes(input)).toBe(expected);
  });
});

describe("renderLine", () => {
  test.each([
    ["a progress line redrawn with a carriage return", "10%\r50%\r100%", "100%"],
    ["a shorter redraw leaves the rest of the old text", "abcdef\rxy", "xycdef"],
    ["a trailing carriage return of a CRLF", "done\r", "done"],
    ["backspace", "abc\b\bX", "aXc"],
    ["trailing blanks", "text   ", "text"],
  ])("%s", (_name, input, expected) => {
    expect(renderLine(input)).toBe(expected);
  });

  test("lines are split after the escapes are gone", () => {
    expect(logicalLines("\x1b[32mone\x1b[0m\r\ntwo\r\n")).toEqual(["one", "two", ""]);
  });
});

describe("readLineWindow", () => {
  test("reads, and a second read from nextLine returns nothing", () => {
    const first = readLineWindow("a\nb\nc\n", 0, false, 0, 100);
    expect(first).toEqual({ lines: ["a", "b", "c"], nextLine: 3, truncated: false });
    expect(readLineWindow("a\nb\nc\n", 0, false, first.nextLine, 100).lines).toEqual([]);
  });

  test("new output returns only the new lines", () => {
    expect(readLineWindow("a\nb\nc\nd\n", 0, false, 3, 100)).toMatchObject({ lines: ["d"], nextLine: 4 });
  });

  test("maxLines cuts the window and nextLine continues after it", () => {
    expect(readLineWindow("a\nb\nc\n", 0, false, 0, 2)).toMatchObject({ lines: ["a", "b"], nextLine: 2 });
  });

  test("an unfinished last line is returned and read again once finished", () => {
    const partial = readLineWindow("a\nprompt> ", 0, false, 0, 100);
    expect(partial).toMatchObject({ lines: ["a", "prompt>"], nextLine: 1 });
    expect(readLineWindow("a\nprompt> ls\nfile\n", 0, false, partial.nextLine, 100).lines).toEqual(["prompt> ls", "file"]);
  });

  test("lines the ring dropped set truncated and start at the oldest kept line (its stub is skipped)", () => {
    // the terminal wrote 10 lines; the ring holds the end of line 6 and lines 7 to 9
    const window = readLineWindow("tail6\nl7\nl8\nl9\n", 6, true, 0, 100);
    expect(window).toEqual({ lines: ["l7", "l8", "l9"], nextLine: 10, truncated: true });
    expect(readLineWindow("tail6\nl7\nl8\nl9\n", 6, true, 8, 100)).toMatchObject({ lines: ["l8", "l9"], truncated: false });
  });
});

test("countNewlines", () => {
  expect(countNewlines(new TextEncoder().encode("a\r\nb\nc"))).toBe(2);
});

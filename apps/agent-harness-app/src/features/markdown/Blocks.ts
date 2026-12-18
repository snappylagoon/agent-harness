// A streamed answer is parsed again on every delta, so the cost grows with the square of its length. Cutting the text into its top-level blocks lets
// each finished block be parsed ONCE (a memoised component per block), and only the block still being written is parsed on each delta.
// The cut is made only where it cannot change what the whole text parses to: at a blank line, outside a code fence, before a line that starts a plain
// paragraph or a heading (never a list item, a quote, a table, an indented line or HTML, which may continue the block above), and never in a text that
// has a link reference or footnote definition, or a line that starts with HTML (those reach across blank lines). `blocks.join("") === text` always.

const FENCE = /^ {0,3}(```|~~~)/;
const STARTS_PLAIN = /^(#{1,6}[ \t]|[^\s#\-*+>|<[\d`~_=!:\\])/;
const DEFINITION = /^ {0,3}(\[[^\]]+\]:|<)/m;

export function splitBlocks(text: string): string[] {
  if (!text.includes("\n\n") || DEFINITION.test(text)) return [text];
  const lines = text.split("\n");
  const blocks: string[] = [];
  let current: string[] = [];
  let fenced = false;
  let blankBefore = false;
  for (const [index, line] of lines.entries()) {
    if (blankBefore && !fenced && line.trim() !== "" && STARTS_PLAIN.test(line) && current.length > 0) {
      blocks.push(`${current.join("\n")}\n`);
      current = [];
    }
    current.push(line);
    if (FENCE.test(line)) fenced = !fenced;
    blankBefore = line.trim() === "" && !fenced;
  }
  blocks.push(current.join("\n"));
  return blocks;
}

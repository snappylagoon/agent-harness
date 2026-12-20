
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

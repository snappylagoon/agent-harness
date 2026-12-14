/** Textareas normalize CRLF/CR to LF. Preserve untouched source bytes across an edit. */
export function editSource(source: string, value: string): string {
  const display = source.replace(/\r\n?/g, "\n");
  if (display === value) return source;
  let start = 0;
  while (start < display.length && start < value.length && display[start] === value[start]) start += 1;
  let end = display.length;
  let nextEnd = value.length;
  while (end > start && nextEnd > start && display[end - 1] === value[nextEnd - 1]) { end -= 1; nextEnd -= 1; }
  const offset = (index: number): number => {
    let at = 0;
    for (let normalized = 0; normalized < index; normalized += 1) {
      at += source[at] === "\r" && source[at + 1] === "\n" ? 2 : 1;
    }
    return at;
  };
  const newline = /\r\n/.test(source) && !/(?<!\r)\n/.test(source) ? "\r\n" : "\n";
  return source.slice(0, offset(start)) + value.slice(start, nextEnd).replace(/\n/g, newline) + source.slice(offset(end));
}

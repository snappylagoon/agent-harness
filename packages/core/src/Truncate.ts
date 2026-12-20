
export const STORED_MARKER = "…[truncated]";

export const NOT_SHOWN = /…\[(\d+) more characters not shown\]$/;

export function wellFormedPrefix(text: string, limit: number): string {
  let end = Math.min(text.length, Math.max(0, Math.floor(limit)));
  const last = text.charCodeAt(end - 1);
  if (end > 0 && end < text.length && last >= 0xd800 && last <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

export function shown(text: string, limit: number): string {
  if (text.length <= limit) {
    return text;
  }
  const head = wellFormedPrefix(text, limit);
  return `${head}…[${text.length - head.length} more characters not shown]`;
}

export function cutWithin(text: string, limit: number, marker: string = STORED_MARKER): string {
  if (text.length <= limit) {
    return text;
  }
  return limit <= marker.length ? wellFormedPrefix(text, limit) : wellFormedPrefix(text, limit - marker.length) + marker;
}

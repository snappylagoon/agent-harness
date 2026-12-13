/**
 * Cutting text to a size, the one way: by characters, never inside a character made of two code units, and never silently.
 *
 * - `shown`: text a model reads. Its start, then `…[N more characters not shown]` (outside the limit): the prompts of the
 *   summarising operations name this marker, so a model that meets it knows the rest exists and is not available.
 * - `cutWithin`: a detail that is stored. The marker (`…[truncated]`) counts inside the limit, so the result never exceeds it.
 * - `wellFormedPrefix`: the bare cut, for a caller that marks it in its own way.
 */

/** The marker a stored detail ends with when it was cut (`cutWithin`). */
export const STORED_MARKER = "…[truncated]";

/** The end of a text `shown` cut, with the number of characters left out as group 1. */
export const NOT_SHOWN = /…\[(\d+) more characters not shown\]$/;

/** At most `limit` code units of `text`, ending on a whole character. */
export function wellFormedPrefix(text: string, limit: number): string {
  let end = Math.min(text.length, Math.max(0, Math.floor(limit)));
  const last = text.charCodeAt(end - 1);
  if (end > 0 && end < text.length && last >= 0xd800 && last <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

/** `text` whole when at most `limit` characters, else its start and `…[N more characters not shown]`. */
export function shown(text: string, limit: number): string {
  if (text.length <= limit) {
    return text;
  }
  const head = wellFormedPrefix(text, limit);
  return `${head}…[${text.length - head.length} more characters not shown]`;
}

/**
 * `text` whole when at most `limit` characters, else its start and `marker`, the two together within `limit`. A limit the
 * marker does not fit in gets the bare start, so the result is never longer than the limit.
 */
export function cutWithin(text: string, limit: number, marker: string = STORED_MARKER): string {
  if (text.length <= limit) {
    return text;
  }
  return limit <= marker.length ? wellFormedPrefix(text, limit) : wellFormedPrefix(text, limit - marker.length) + marker;
}

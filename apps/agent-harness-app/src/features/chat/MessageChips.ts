// A sent message as segments: plain text and chips. Text stays the source of truth; a chip is a view over a token (`$skill`, `@file`, `@folder`) the catalogue knows.
// Same token rules as the composer (`scanReferences`: word start, UTF-16 offsets); a token the catalogue does not know stays text.
import { REFERENCE_KINDS, resolveKind, scanReferences } from "../editor/ReferenceTokens";
import type { KnownReferences, PillKind } from "../editor/ReferenceTokens";

export const SegmentType = { Text: "text", Chip: "chip" } as const;

export type MessageSegment =
  | { readonly type: typeof SegmentType.Text; readonly text: string }
  | { readonly type: typeof SegmentType.Chip; readonly kind: PillKind; readonly id: string; readonly label: string; readonly raw: string };

export function splitMessageText(text: string, known: KnownReferences): readonly MessageSegment[] {
  const segments: MessageSegment[] = [];
  let cursor = 0;
  for (const token of scanReferences(text)) {
    const kind = resolveKind(token, known);
    if (kind === null) continue;
    if (token.from > cursor) segments.push({ type: SegmentType.Text, text: text.slice(cursor, token.from) });
    segments.push({ type: SegmentType.Chip, kind, id: token.id, label: REFERENCE_KINDS[kind].label(token.id), raw: text.slice(token.from, token.to) });
    cursor = token.to;
  }
  if (cursor < text.length) segments.push({ type: SegmentType.Text, text: text.slice(cursor) });
  return segments;
}

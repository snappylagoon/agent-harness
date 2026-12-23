import { AttachmentTokenKind, parseAttachmentMatch, tokenPattern } from "../editor/AttachmentTokens";
import { REFERENCE_KINDS, resolveKind, scanReferences } from "../editor/ReferenceTokens";
import type { KnownReferences, PillKind } from "../editor/ReferenceTokens";
import type { MessageAttachment, MessageReference } from "../attachments/MessageAttachments";

export const SegmentType = { Text: "text", Chip: "chip", Attachment: "attachment" } as const;

export type MessageSegment =
  | { readonly type: typeof SegmentType.Text; readonly text: string }
  | { readonly type: typeof SegmentType.Chip; readonly kind: PillKind; readonly id: string; readonly label: string; readonly raw: string }
  | {
      readonly type: typeof SegmentType.Attachment;
      readonly attachmentKind: AttachmentTokenKind;
      readonly number: number;
      readonly name: string | null;
      readonly label: string;
      readonly raw: string;
      /** The stored file the token points at; null when the message does not carry it. */
      readonly fileId: string | null;
    };

export function mergeMessageReferences(base: KnownReferences, references?: readonly MessageReference[]): KnownReferences {
  if (references === undefined || references.length === 0) return base;
  const skills = new Set(base.skills);
  const prompts = new Set(base.prompts ?? []);
  const paths = new Set(base.paths);
  const folders = new Set(base.folders);
  for (const ref of references) {
    if (ref.kind === "skill") skills.add(ref.id);
    else if (ref.kind === "prompt") prompts.add(ref.id);
    else if (ref.kind === "file") paths.add(ref.id);
    else if (ref.kind === "folder") {
      paths.add(ref.id);
      folders.add(ref.id);
    }
  }
  return { skills, prompts, paths, folders };
}

type Hit = { readonly from: number; readonly to: number; readonly segment: Exclude<MessageSegment, { readonly type: typeof SegmentType.Text }> };

export function splitMessageText(
  text: string,
  known: KnownReferences,
  attachments: readonly Pick<MessageAttachment, "name" | "fileId">[] = [],
): readonly MessageSegment[] {
  const hits: Hit[] = [];
  for (const token of scanReferences(text)) {
    const kind = resolveKind(token, known) ?? token.explicitKind ?? null;
    if (kind === null) continue;
    hits.push({
      from: token.from,
      to: token.to,
      segment: { type: SegmentType.Chip, kind, id: token.id, label: token.label ?? REFERENCE_KINDS[kind].label(token.id), raw: text.slice(token.from, token.to) },
    });
  }
  const re = tokenPattern();
  for (let match = re.exec(text); match !== null; match = re.exec(text)) {
    const from = match.index;
    const raw = match[0];
    const to = from + raw.length;
    const parsed = parseAttachmentMatch(match);
    if (parsed.mode === "link") {
      const idx = attachments.findIndex((item) => item.fileId === parsed.id);
      const number = idx >= 0 ? idx + 1 : 1;
      const item = idx >= 0 ? attachments[idx] : undefined;
      const name = item?.name ?? (parsed.kind === AttachmentTokenKind.File ? parsed.label : null);
      const label = parsed.kind === AttachmentTokenKind.Image ? (idx >= 0 ? `Image #${number}` : parsed.label) : (name ?? parsed.label);
      hits.push({
        from,
        to,
        segment: { type: SegmentType.Attachment, attachmentKind: parsed.kind, number, name, label, raw, fileId: item?.fileId ?? null },
      });
      continue;
    }
    if (parsed.number < 1 || (attachments.length > 0 && parsed.number > attachments.length)) continue;
    const item = attachments[parsed.number - 1];
    const name = item?.name ?? null;
    const label = parsed.kind === AttachmentTokenKind.File && name !== null && name !== "" ? name : `${parsed.kind} #${parsed.number}`;
    hits.push({
      from,
      to,
      segment: { type: SegmentType.Attachment, attachmentKind: parsed.kind, number: parsed.number, name, label, raw, fileId: item?.fileId ?? null },
    });
  }
  hits.sort((a, b) => a.from - b.from);
  const segments: MessageSegment[] = [];
  let cursor = 0;
  for (const hit of hits) {
    if (hit.from < cursor) continue;
    if (hit.from > cursor) segments.push({ type: SegmentType.Text, text: text.slice(cursor, hit.from) });
    segments.push(hit.segment);
    cursor = hit.to;
  }
  if (cursor < text.length) segments.push({ type: SegmentType.Text, text: text.slice(cursor) });
  return segments;
}

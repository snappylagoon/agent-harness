import { Fragment, useMemo, type ReactNode } from "react";

import { ClampedContent } from "@/components/ui/clamped-content";
import type { MessageAttachment, MessageReference } from "../attachments/MessageAttachments";
import { TypedMarkdown } from "../markdown/Markdown";
import { slotMark } from "../markdown/TypedText";
import { CatalogueStatus } from "../editor/ReferenceTokens";
import type { KnownReferences } from "../editor/ReferenceTokens";
import { BubbleSide, MessageBubble } from "./MessageBubble";
import { SegmentType, mergeMessageReferences, splitMessageText } from "./MessageChips";
import type { MessageSegment } from "./MessageChips";
import { AttachmentReferenceChip, ReferenceChip } from "./ReferenceChip";
import { useKnownReferences } from "./useKnownReferences";

const EMPTY_KNOWN: KnownReferences = { skills: new Set(), prompts: new Set(), paths: new Set(), folders: new Set() };

type UserTextProps = {
  readonly text: string;
  readonly references?: readonly MessageReference[] | undefined;
  readonly attachments?: readonly MessageAttachment[] | undefined;
};

function useMessageSegments({ text, references, attachments }: UserTextProps): readonly MessageSegment[] {
  const catalogue = useKnownReferences();
  const base = catalogue.status === CatalogueStatus.Ready ? catalogue : EMPTY_KNOWN;
  const known = useMemo(() => mergeMessageReferences(base, references), [base, references]);
  if (catalogue.status !== CatalogueStatus.Ready && (references === undefined || references.length === 0) && (attachments === undefined || attachments.length === 0)) {
    return [{ type: SegmentType.Text, text }];
  }
  return splitMessageText(text, known, attachments);
}

function pillOf(segment: Exclude<MessageSegment, { readonly type: typeof SegmentType.Text }>, attachments: UserTextProps["attachments"], key: number): ReactNode {
  return segment.type === SegmentType.Chip ? (
    <ReferenceChip key={key} kind={segment.kind} id={segment.id} label={segment.label} />
  ) : (
    <AttachmentReferenceChip key={key} attachmentKind={segment.attachmentKind} number={segment.number} name={segment.name} label={segment.label} attachment={attachments?.find((item) => item.fileId === segment.fileId)} />
  );
}

/** The message as typed, with its pills: for short previews (the queue). */
export function UserText(props: UserTextProps): ReactNode {
  const segments = useMessageSegments(props);
  return <span>{segments.map((segment, index) => segment.type === SegmentType.Text ? <Fragment key={index}>{segment.text}</Fragment> : pillOf(segment, props.attachments, index))}</span>;
}

/** The message as markdown, with the same pills in place. */
function UserMarkdown(props: UserTextProps): ReactNode {
  const slots: ReactNode[] = [];
  const raws: string[] = [];
  const text = useMessageSegments(props).map((segment) => {
    if (segment.type === SegmentType.Text) return segment.text;
    slots.push(pillOf(segment, props.attachments, slots.length));
    raws.push(segment.raw);
    return slotMark(raws.length - 1);
  }).join("");
  return <TypedMarkdown text={text} slots={slots} raws={raws} />;
}

export function UserMessageBubble({
  messageKey,
  text,
  references,
  attachments,
}: {
  readonly messageKey: string;
  readonly text: string;
  readonly references?: readonly MessageReference[] | undefined;
  readonly attachments?: readonly MessageAttachment[] | undefined;
}) {
  return (
    <MessageBubble side={BubbleSide.Right}>
      <ClampedContent messageKey={messageKey}>
        <UserMarkdown text={text} references={references} attachments={attachments} />
      </ClampedContent>
    </MessageBubble>
  );
}

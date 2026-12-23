import { Fragment, useMemo, type ReactNode } from "react";

import { ClampedContent } from "@/components/ui/clamped-content";
import type { MessageAttachment, MessageReference } from "../attachments/MessageAttachments";
import { CatalogueStatus } from "../editor/ReferenceTokens";
import type { KnownReferences } from "../editor/ReferenceTokens";
import { BubbleSide, MessageBubble } from "./MessageBubble";
import { SegmentType, mergeMessageReferences, splitMessageText } from "./MessageChips";
import { AttachmentReferenceChip, ReferenceChip } from "./ReferenceChip";
import { useKnownReferences } from "./useKnownReferences";

const EMPTY_KNOWN: KnownReferences = { skills: new Set(), prompts: new Set(), paths: new Set(), folders: new Set() };

export function UserText({
  text,
  references,
  attachments,
}: {
  readonly text: string;
  readonly references?: readonly MessageReference[] | undefined;
  readonly attachments?: readonly MessageAttachment[] | undefined;
}): ReactNode {
  const catalogue = useKnownReferences();
  const base = catalogue.status === CatalogueStatus.Ready ? catalogue : EMPTY_KNOWN;
  const known = useMemo(() => mergeMessageReferences(base, references), [base, references]);
  if (catalogue.status !== CatalogueStatus.Ready && (references === undefined || references.length === 0) && (attachments === undefined || attachments.length === 0)) {
    return <span>{text}</span>;
  }
  return (
    <span>
      {splitMessageText(text, known, attachments).map((segment, index) =>
        segment.type === SegmentType.Text ? (
          <Fragment key={index}>{segment.text}</Fragment>
        ) : segment.type === SegmentType.Chip ? (
          <ReferenceChip key={index} kind={segment.kind} id={segment.id} label={segment.label} />
        ) : (
          <AttachmentReferenceChip key={index} attachmentKind={segment.attachmentKind} number={segment.number} name={segment.name} label={segment.label} attachment={attachments?.find((item) => item.fileId === segment.fileId)} />
        ),
      )}
    </span>
  );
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
        <UserText text={text} references={references} attachments={attachments} />
      </ClampedContent>
    </MessageBubble>
  );
}

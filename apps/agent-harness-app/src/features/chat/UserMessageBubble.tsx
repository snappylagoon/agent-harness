import { Fragment, type ReactNode } from "react";

import { ClampedContent } from "@/components/ui/clamped-content";
import { CatalogueStatus } from "../editor/ReferenceTokens";
import { BubbleSide, MessageBubble } from "./MessageBubble";
import { SegmentType, splitMessageText } from "./MessageChips";
import { ReferenceChip } from "./ReferenceChip";
import { useKnownReferences } from "./useKnownReferences";

function UserText({ text }: { readonly text: string }): ReactNode {
  const catalogue = useKnownReferences();
  if (catalogue.status !== CatalogueStatus.Ready) return <span>{text}</span>;
  return (
    <span>
      {splitMessageText(text, catalogue).map((segment, index) => (segment.type === SegmentType.Text ? <Fragment key={index}>{segment.text}</Fragment> : <ReferenceChip key={index} kind={segment.kind} id={segment.id} label={segment.label} />))}
    </span>
  );
}

export function UserMessageBubble({ messageKey, text }: { readonly messageKey: string; readonly text: string }) {
  return <MessageBubble side={BubbleSide.Right}>
    <ClampedContent messageKey={messageKey}><UserText text={text} /></ClampedContent>
  </MessageBubble>;
}

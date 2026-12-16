import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

import { Bubble, BubbleContent } from "@/components/ui/bubble";

// The ONE bubble of the chat: the person's message (right, no icon) and an agent's message (left: a header line with the agent's icon and label, the bubble under it)
// are this component with another side, so they cannot drift. Long text wraps and stays inside the container; an agent's long text scrolls inside its bubble.

export const BubbleSide = { Left: "left", Right: "right" } as const;
export type BubbleSide = (typeof BubbleSide)[keyof typeof BubbleSide];

export type MessageBubbleProps = {
  readonly side: BubbleSide;
  /** The agent's icon, in the header line of a left bubble; none for the person's. */
  readonly icon?: LucideIcon;
  /** Replaces the icon in the header line (an agent avatar with its badges). */
  readonly lead?: ReactNode;
  /** `destructive` for an error. */
  readonly variant?: "muted" | "destructive";
  readonly label?: string;
  /** With `onToggle`: the header is a button with a chevron and the bubble under it is drawn only while `open`. Without it the bubble is always drawn. */
  readonly open?: boolean;
  readonly onToggle?: () => void;
  readonly children: ReactNode;
};

/** The line above a left bubble: the icon and the label on ONE row, centered with each other, the same height whatever the label is. */
function BubbleHeader({ icon: Icon, lead, label, open, onToggle }: { readonly icon?: LucideIcon; readonly lead?: ReactNode; readonly label?: string; readonly open?: boolean; readonly onToggle?: () => void }): ReactNode {
  const content = (
    <>
      {lead ?? (Icon === undefined ? null : <Icon aria-hidden className="size-4 shrink-0" />)}
      {label === undefined ? null : <span className="text-xs">{label}</span>}
      {onToggle === undefined ? null : <ChevronRightIcon aria-hidden className={`size-3.5 shrink-0 transition-transform ${open === true ? "rotate-90" : ""}`} />}
    </>
  );
  const line = `flex ${lead === undefined ? "h-6" : "h-7"} min-w-0 items-center gap-2 text-muted-foreground`;
  if (onToggle === undefined) {
    return <div data-slot="agent-message-header" className={line}>{content}</div>;
  }
  return (
    <button type="button" data-slot="agent-message-header" aria-expanded={open === true} onClick={onToggle} className={`${line} w-fit cursor-pointer rounded-md text-left outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50`}>
      {content}
    </button>
  );
}

export function MessageBubble({ side, icon, lead, variant = "muted", label, open, onToggle, children }: MessageBubbleProps): ReactNode {
  const right = side === BubbleSide.Right;
  const bubble = (
    <Bubble align={right ? "end" : "start"} variant={variant} data-side={side}>
      <BubbleContent className={`flex min-w-0 flex-col gap-2 whitespace-pre-wrap ${right ? "" : "max-h-96 overflow-y-auto rounded-2xl rounded-tl-sm"}`}>{children}</BubbleContent>
    </Bubble>
  );
  if (right) {
    return bubble;
  }
  return (
    <div data-slot="agent-message" className="flex min-w-0 max-w-full flex-col gap-1">
      {icon === undefined && lead === undefined && label === undefined ? null : <BubbleHeader icon={icon} lead={lead} label={label} open={open} onToggle={onToggle} />}
      {onToggle !== undefined && open !== true ? null : bubble}
    </div>
  );
}

/** A structured agent message: the words first, the ids small and muted under them. */
export function BlockBubble({ icon, lead, label, text, meta, variant, open, onToggle }: { readonly icon: LucideIcon; readonly lead?: ReactNode; readonly label: string; readonly text: string; readonly meta: readonly string[]; readonly variant?: "muted" | "destructive"; readonly open?: boolean; readonly onToggle?: () => void }): ReactNode {
  return (
    <MessageBubble side={BubbleSide.Left} icon={icon} lead={lead} label={label} variant={variant} open={open} onToggle={onToggle}>
      <span>{text}</span>
      {meta.length === 0 ? null : <span data-slot="agent-message-meta" className="text-xs text-muted-foreground">{meta.join(" · ")}</span>}
    </MessageBubble>
  );
}

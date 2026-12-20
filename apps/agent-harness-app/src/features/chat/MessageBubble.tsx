import { ChevronRightIcon } from "lucide-react";
import { useId } from "react";
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { ClampedContent } from "@/components/ui/clamped-content";
import { Markdown } from "../markdown/Markdown";


export const BubbleSide = { Left: "left", Right: "right" } as const;
export type BubbleSide = (typeof BubbleSide)[keyof typeof BubbleSide];

export type MessageBubbleProps = {
  readonly side: BubbleSide;
  readonly dataAttributes?: Readonly<Record<`data-${string}`, string>>;
  readonly headerClassName?: string;
  readonly icon?: LucideIcon;
  readonly lead?: ReactNode;
  readonly variant?: "muted" | "destructive";
  readonly label?: string;
  readonly open?: boolean;
  readonly onToggle?: () => void;
  readonly children: ReactNode;
};

function HeaderChevron(): ReactNode {
  return <ChevronRightIcon data-slot="agent-message-chevron" aria-hidden className="size-3.5 shrink-0 transition-transform group-aria-expanded/agent-message-header:rotate-90" />;
}

function BubbleHeader({ icon: Icon, lead, label, headerClassName, open, onToggle }: { readonly icon?: LucideIcon; readonly lead?: ReactNode; readonly label?: string; readonly headerClassName?: string; readonly open?: boolean; readonly onToggle?: () => void }): ReactNode {
  const chevron = onToggle === undefined ? null : <HeaderChevron />;
  const content = (
    <>
      {lead ?? (Icon === undefined ? null : <Icon aria-hidden className="size-4 shrink-0" />)}
      {label === undefined ? null : <span className="text-xs">{label}</span>}
      {chevron}
    </>
  );
  const line = `flex ${lead === undefined ? "h-6" : "h-7"} min-w-0 items-center gap-2 ${headerClassName ?? "text-muted-foreground"}`;
  if (onToggle === undefined) {
    return <div data-slot="agent-message-header" className={line}>{content}</div>;
  }
  return (
    <button type="button" data-slot="agent-message-header" aria-expanded={open === true} onClick={onToggle} className={`group/agent-message-header ${line} w-full cursor-pointer rounded-md text-left outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50`}>
      {content}
    </button>
  );
}

export function MessageBubble({ side, icon, lead, dataAttributes, headerClassName, variant = "muted", label, open, onToggle, children }: MessageBubbleProps): ReactNode {
  const right = side === BubbleSide.Right;
  const bubble = (
    <Bubble align={right ? "end" : "start"} variant={variant} data-side={side}>
      <BubbleContent className={`flex min-w-0 flex-col gap-2 ${right ? "whitespace-pre-wrap" : "whitespace-normal rounded-2xl rounded-tl-sm text-foreground"}`}>{children}</BubbleContent>
    </Bubble>
  );
  if (right) {
    return bubble;
  }
  return (
    <div data-slot="agent-message" {...dataAttributes} className="flex min-w-0 max-w-full flex-col gap-1">
      {icon === undefined && lead === undefined && label === undefined ? null : <BubbleHeader icon={icon} lead={lead} label={label} headerClassName={headerClassName} open={open} onToggle={onToggle} />}
      {onToggle !== undefined && open !== true ? null : bubble}
    </div>
  );
}

export function BlockBubble({ icon, lead, label, text, meta, dataAttributes, headerClassName, variant, open, onToggle, clampKey }: { readonly icon?: LucideIcon; readonly lead?: ReactNode; readonly label?: string; readonly text: string; readonly meta: readonly string[];  readonly dataAttributes?: Readonly<Record<`data-${string}`, string>>;  readonly headerClassName?: string; readonly variant?: "muted" | "destructive"; readonly open?: boolean; readonly onToggle?: () => void;  readonly clampKey?: string }): ReactNode {
  const own = useId();
  return (
    <MessageBubble side={BubbleSide.Left} icon={icon} lead={lead} label={label} dataAttributes={dataAttributes} headerClassName={headerClassName} variant={variant} open={open} onToggle={onToggle}>
      <ClampedContent messageKey={clampKey ?? own} toggleSide="start" expandedScroll bleed="0.75rem"><Markdown>{text}</Markdown></ClampedContent>
      {meta.length === 0 ? null : <span data-slot="agent-message-meta" className="text-xs text-muted-foreground">{meta.join(" · ")}</span>}
    </MessageBubble>
  );
}

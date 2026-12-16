import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

import { Bubble, BubbleContent } from "@/components/ui/bubble";

// The ONE bubble of the chat: the person's message (right, no icon) and an agent's message (left, the agent's icon before it) are this component with another
// side, so they cannot drift. Long text wraps and stays inside the container; an agent's long text scrolls inside its bubble.

export const BubbleSide = { Left: "left", Right: "right" } as const;
export type BubbleSide = (typeof BubbleSide)[keyof typeof BubbleSide];

export type MessageBubbleProps = {
  readonly side: BubbleSide;
  /** The agent's icon, drawn before a left bubble; none for the person's. */
  readonly icon?: LucideIcon;
  /** `destructive` for an error. */
  readonly variant?: "muted" | "destructive";
  readonly label?: string;
  readonly children: ReactNode;
};

export function MessageBubble({ side, icon: Icon, variant = "muted", label, children }: MessageBubbleProps): ReactNode {
  const right = side === BubbleSide.Right;
  const bubble = (
    <Bubble align={right ? "end" : "start"} variant={variant} data-side={side}>
      <BubbleContent className={`flex min-w-0 flex-col gap-2 whitespace-pre-wrap ${right ? "" : "max-h-96 overflow-y-auto"}`}>{children}</BubbleContent>
    </Bubble>
  );
  if (right) {
    return bubble;
  }
  return (
    <div data-slot="agent-message" className="flex min-w-0 max-w-full items-start gap-2">
      {Icon === undefined ? null : (
        <span aria-hidden className="mt-1.5 flex size-6 shrink-0 items-center justify-center text-muted-foreground">
          <Icon className="size-4" />
        </span>
      )}
      <div className="flex min-w-0 flex-col gap-1">
        {label === undefined ? null : <span className="text-xs text-muted-foreground">{label}</span>}
        {bubble}
      </div>
    </div>
  );
}

/** A structured agent message: the words first, the ids small and muted under them. */
export function BlockBubble({ icon, label, text, meta, variant }: { readonly icon: LucideIcon; readonly label: string; readonly text: string; readonly meta: readonly string[]; readonly variant?: "muted" | "destructive" }): ReactNode {
  return (
    <MessageBubble side={BubbleSide.Left} icon={icon} label={label} variant={variant}>
      <span>{text}</span>
      {meta.length === 0 ? null : <span data-slot="agent-message-meta" className="text-xs text-muted-foreground">{meta.join(" · ")}</span>}
    </MessageBubble>
  );
}

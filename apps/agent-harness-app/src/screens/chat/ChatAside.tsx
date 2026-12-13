import { cn } from "cn";
import { usePane } from "../../features/layout/PaneContext";
import { Slot, useSlot } from "../../slots/Slot";
import { UiSlot } from "../../slots/Slots";
import type { SessionSlotContext } from "../../slots/Slots";

// The `chat.aside` slot: a second column beside the thread for what a plugin shows next to a conversation. It exists only when a plugin has an
// entry for this session, so the thread keeps its whole width otherwise; below `lg` it is not drawn (the thread comes first on a narrow window); in a dock pane the width of the pane decides, not the window's (`@container/pane`, set by `PaneHost`).

export function ChatAside({ ctx }: { readonly ctx: SessionSlotContext }) {
  const entries = useSlot(UiSlot.ChatAside, ctx);
  const { paneId } = usePane();
  if (entries.length === 0) {
    return null;
  }
  return (
    <aside aria-label="Side panel" data-ui-aside-column className={cn("hidden w-80 shrink-0 flex-col gap-3 overflow-y-auto border-l p-4", paneId === null ? "lg:flex" : "@4xl/pane:flex")}>
      <Slot slot={UiSlot.ChatAside} ctx={ctx} />
    </aside>
  );
}

import { cn } from "cn";
import { usePane } from "../../features/layout/PaneContext";
import { Slot, useSlot } from "../../slots/Slot";
import { UiSlot } from "../../slots/Slots";
import type { SessionSlotContext } from "../../slots/Slots";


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

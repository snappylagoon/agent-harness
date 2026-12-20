import { Slot, useSlot } from "../../slots/Slot";
import { UiSlot } from "../../slots/Slots";
import type { TurnSlotContext } from "../../slots/Slots";


type SectionSlot = typeof UiSlot.TurnPanel | typeof UiSlot.TurnHistory;

export function TurnSection({ slot, heading, ctx }: { readonly slot: SectionSlot; readonly heading: string; readonly ctx: TurnSlotContext }) {
  const entries = useSlot(slot, ctx);
  if (entries.length === 0) {
    return null;
  }
  return (
    <div data-ui-section={slot} className="flex flex-col gap-1 border-t pt-2 text-xs">
      <span className="font-medium">{heading}</span>
      <Slot slot={slot} ctx={ctx} />
    </div>
  );
}

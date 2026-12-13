import { Slot, useSlot } from "../../slots/Slot";
import { UiSlot } from "../../slots/Slots";
import type { TurnSlotContext } from "../../slots/Slots";

// A section of the turn's options popover that a plugin fills (`chat.turn.panel`: more about the turn; `chat.turn.history`: its history). Add-only: with
// no entry there is no section and no heading, so the popover is what it was.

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

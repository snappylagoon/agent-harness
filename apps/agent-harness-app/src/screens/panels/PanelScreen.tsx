import { useSyncExternalStore } from "react";

import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { useSlotRegistry } from "../../slots/Slot";

// A plugin's panel as a screen. The registry holds it (`Contribution.panel`), so a plugin that reloads changes it here with no reload, and one
// that is unloaded leaves this page saying so. The panel's own blocks guard themselves (slots/Blocks.tsx).

export function PanelScreen({ panelId }: { panelId: string }) {
  const registry = useSlotRegistry();
  useSyncExternalStore(registry.subscribe, registry.version);
  const entry = registry.get(panelId);
  if (entry?.panel === undefined) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>This panel is not available</EmptyTitle>
          <EmptyDescription>The plugin that offered it is not loaded.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <section aria-label={entry.label ?? "Panel"} className="flex flex-col gap-4" data-panel={panelId}>
      <h2 className="text-lg font-semibold">{entry.label ?? "Panel"}</h2>
      {entry.panel()}
    </section>
  );
}

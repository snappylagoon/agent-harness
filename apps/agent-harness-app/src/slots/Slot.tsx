import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { ErrorBoundary } from "../lib/ErrorBoundary";
import { EntryPlaceholder } from "./Placeholder";
import { createSlotRegistry, ownerOf } from "./Slots";
import type { Contribution, SlotContexts, SlotPosition, SlotRegistry, UiSlot } from "./Slots";


const EMPTY = createSlotRegistry();
const SlotsContext = createContext<SlotRegistry>(EMPTY);

export function SlotsProvider({ registry, children }: { readonly registry: SlotRegistry; readonly children: ReactNode }) {
  return <SlotsContext.Provider value={registry}>{children}</SlotsContext.Provider>;
}

export const useSlotRegistry = (): SlotRegistry => useContext(SlotsContext);

export function useSlot<S extends UiSlot>(slot: S, ctx: SlotContexts[S], key?: string): readonly Contribution<S>[] {
  const registry = useSlotRegistry();
  const version = useSyncExternalStore(registry.subscribe, registry.version);
  const { route = null, sessionType = null, tool = null } = ctx;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => registry.list(slot, { route, sessionType, tool }, key), [registry, version, slot, key, route, sessionType, tool]);
}

function Rendered<S extends UiSlot>({ entry, ctx, position }: { readonly entry: Contribution<S>; readonly ctx: SlotContexts[S]; readonly position: SlotPosition }) {
  return <>{entry.render(ctx, position)}</>;
}

export function SlotEntry<S extends UiSlot>({ entry, ctx, position }: { readonly entry: Contribution<S>; readonly ctx: SlotContexts[S]; readonly position: SlotPosition }) {
  return (
    <ErrorBoundary label={`UI slot entry "${entry.id}" failed while rendering`} fallback={(error) => (ownerOf(entry.id) === "app" ? null : <EntryPlaceholder id={entry.id} reason={error.message} crashed />)}>
      <Rendered entry={entry} ctx={ctx} position={position} />
    </ErrorBoundary>
  );
}

export function Slot<S extends UiSlot>({ slot, ctx, slotKey, siblings = 0 }: { readonly slot: S; readonly ctx: SlotContexts[S]; readonly slotKey?: string; readonly siblings?: number }) {
  const entries = useSlot(slot, ctx, slotKey);
  return (
    <>
      {entries.map((entry, index) => (
        <SlotEntry key={entry.id} entry={entry} ctx={ctx} position={{ index, count: entries.length + siblings }} />
      ))}
    </>
  );
}

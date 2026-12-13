import { GripVerticalIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";

import { clearPluginState, readPluginState, writePluginState } from "../../lib/PluginState";
import { entryDefaultPosition, entryWidth, useFloatingEntries } from "../../slots/Entries";
import { SlotEntry } from "../../slots/Slot";
import { UiSlot, ownerOf } from "../../slots/Slots";
import type { Contribution } from "../../slots/Slots";
import { KEY_STEP, clampPoint, readPoint } from "./Geometry";
import { useBrowserOverlayBox } from "../browser/useBrowserOverlayBox";
import type { Point } from "./Geometry";

// The floating layer (slot `app.floating`): mounted once in the shell, above every screen and across route changes, so a widget never remounts when
// the person navigates. The layer itself takes no pointer events and never moves the layout; each widget is fixed on the window, moves by its handle
// (pointer drag or arrow keys), stays inside the window, and keeps its place per plugin through the plugin state.

const FALLBACK_POSITION: Point = { x: 16, y: 80 };
const FALLBACK_WIDTH = 280;
const FALLBACK_HEIGHT = 48;

const stateKey = (id: string): string => `floating.${id}`;
const ownerKey = (id: string): string => ownerOf(id) ?? "app";

function Widget({ entry }: { entry: Contribution<typeof UiSlot.AppFloating> }) {
  const box = useRef<HTMLDivElement | null>(null);
  const [point, setPoint] = useState<Point>(() => readPoint(readPluginState(ownerKey(entry.id), stateKey(entry.id))) ?? entryDefaultPosition(entry) ?? FALLBACK_POSITION);
  const here = useRef(point);
  const nativeOverlay=useBrowserOverlayBox(box,point);
  const stop = useRef<(() => void) | null>(null);

  const fit = (wanted: Point): Point => {
    const size = { width: box.current?.offsetWidth || entryWidth(entry) || FALLBACK_WIDTH, height: box.current?.offsetHeight || FALLBACK_HEIGHT };
    return clampPoint(wanted, size, { width: window.innerWidth, height: window.innerHeight });
  };
  const place = (wanted: Point, keep: boolean): void => {
    const next = fit(wanted);
    here.current = next;
    setPoint(next);
    if (keep) {
      writePluginState(ownerKey(entry.id), stateKey(entry.id), next);
    }
  };

  // a smaller window pulls the widget back in
  useEffect(() => {
    const onResize = (): void => place(here.current, true);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  });
  useEffect(() => () => stop.current?.(), []);

  const startDrag = (event: PointerEvent<HTMLElement>): void => {
    event.preventDefault();
    const grab = { x: event.clientX - here.current.x, y: event.clientY - here.current.y };
    const move = (moved: globalThis.PointerEvent): void => place({ x: moved.clientX - grab.x, y: moved.clientY - grab.y }, false);
    const end = (): void => {
      stop.current?.();
      place(here.current, true);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    stop.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      stop.current = null;
    };
  };
  const onKey = (event: KeyboardEvent<HTMLElement>): void => {
    const by: Point | null = event.key === "ArrowLeft" ? { x: -KEY_STEP, y: 0 } : event.key === "ArrowRight" ? { x: KEY_STEP, y: 0 } : event.key === "ArrowUp" ? { x: 0, y: -KEY_STEP } : event.key === "ArrowDown" ? { x: 0, y: KEY_STEP } : null;
    if (by !== null) {
      event.preventDefault();
      place({ x: here.current.x + by.x, y: here.current.y + by.y }, true);
    }
  };

  const title = entry.label ?? entry.id;
  return (
    <div ref={box} role="group" aria-label={title} data-surface="floating" data-entry={entry.id} style={{ left: point.x, top: point.y, width: entryWidth(entry) ?? FALLBACK_WIDTH,...nativeOverlay }} className="pointer-events-auto absolute flex flex-col rounded-lg border bg-popover text-popover-foreground shadow-lg">
      <div data-slot="floating-header" className="flex h-(--chrome-height) shrink-0 items-center rounded-t-lg border-b px-1">
        <button type="button" aria-label={`Move ${title}`} onPointerDown={startDrag} onKeyDown={onKey} className="flex h-(--chrome-control-height) min-w-0 flex-1 cursor-grab touch-none items-center gap-1 rounded-md px-1 text-xs text-muted-foreground active:cursor-grabbing">
          <GripVerticalIcon className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{title}</span>
        </button>
      </div>
      <div className="p-3">
        <SlotEntry entry={entry} ctx={{}} position={{ index: 0, count: 1 }} />
      </div>
    </div>
  );
}

export function FloatingLayer() {
  const entries = useFloatingEntries({});
  const before = useRef<readonly string[]>([]);
  // an entry that goes away forgets its place: the next one under that id starts at its default
  useEffect(() => {
    const ids = entries.map((entry) => entry.id);
    for (const gone of before.current.filter((id) => !ids.includes(id))) {
      clearPluginState(ownerKey(gone), stateKey(gone));
    }
    before.current = ids;
  }, [entries]);
  if (entries.length === 0) {
    return null;
  }
  return (
    <div data-surface="floating-layer" className="pointer-events-none fixed inset-0 z-50">
      {entries.map((entry) => (
        <Widget key={entry.id} entry={entry} />
      ))}
    </div>
  );
}

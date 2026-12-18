import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";

import { useMessageScrollerScrollable, useMessageScrollerVisibility } from "@/components/ui/message-scroller";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { activeIndexesOf, sampleOf, tickCapacityOf } from "./MessageRail";
import type { RailMark } from "./MessageRail";
import { IDLE, RailEventType, RailKind, isOpen, previewedOf, reduceRail } from "./MessageRailState";
import { JumpTarget, useTranscriptJump } from "./TranscriptJump";

// The message rail (docs/APP.md, "Message navigation"): a thin column of tick marks at the right edge of the chat, one per turn. Hovering a tick opens ONE card (a
// Popover, reused as the pointer moves between ticks) with the "You" message and the "Assistant" message of that turn; a pick jumps there. The pure parts are
// `MessageRail.ts` (marks, sampling, the active mark) and `MessageRailState.ts` (what the card shows).

export const OPEN_DELAY_MS = 80;
export const CLOSE_DELAY_MS = 150;
/** The width of the rail's hit column, and the gap between a tick and its card. */
const CARD_OFFSET = 6;
const FALLBACK_HEIGHT = 600;

type Props = {
  readonly marks: readonly RailMark[];
  readonly liveMark?: RailMark | null;
  /** The height of what covers the bottom of the chat (the composer dock): the rail is centred above it. */
  readonly inset: number;
  /** Draws a turn that the window of the chat left out, before a jump to it (the same as "Show earlier turns"). */
  readonly onReveal: (turnId: string) => void;
};

const focusVisible = (element: HTMLElement): boolean => {
  try {
    return element.matches(":focus-visible");
  } catch {
    return true;
  }
};

export function MessageRail({ marks, liveMark, inset, onReveal }: Props): ReactNode {
  const { jumpTo, forwardWheel } = useTranscriptJump();
  const { visibleMessageIds } = useMessageScrollerVisibility();
  const scrollable = useMessageScrollerScrollable();
  const [state, send] = useReducer(reduceRail, IDLE);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [height, setHeight] = useState<number | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const region = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const ticks = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocus = useRef<string | null>(null);
  const quietFocus = useRef(false);
  const cardFocus = useRef(false);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hovered = useRef<string | null>(null);
  const tapped = useRef(false);

  // The room the rail has: a width where it does not show (or no room) gives 0, and the card closes.
  useLayoutEffect(() => {
    const element = region.current;
    if (element === null || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver((entries) => setHeight(entries[0]?.contentRect.height ?? null));
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  // A wheel over the rail scrolls the chat. Native and not passive: the browser would otherwise scroll on its own as well (the rail is not a scroll box).
  const toolbar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = toolbar.current;
    if (element === null) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      forwardWheel(event);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [forwardWheel, marks.length < 2]);
  const hidden = height === 0;
  useEffect(() => {
    if (hidden) send({ type: RailEventType.RailHidden });
  }, [hidden]);

  const previewed = previewedOf(state);
  useEffect(() => {
    if (previewed !== null) send({ type: RailEventType.MarksChanged, turnIds: marks.map((mark) => mark.turnId) });
  }, [marks, previewed]);
  useEffect(
    () => () => {
      if (openTimer.current !== null) clearTimeout(openTimer.current);
      if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    },
    [],
  );

  const indexOf = useCallback((turnId: string | null): number => (turnId === null ? -1 : marks.findIndex((mark) => mark.turnId === turnId)), [marks]);
  const actives = useMemo(() => activeIndexesOf(marks, visibleMessageIds, !scrollable.end), [marks, visibleMessageIds, scrollable.end]);
  const active = actives[0] ?? -1;
  const stopId = focused !== null && indexOf(focused) >= 0 ? focused : (marks[active]?.turnId ?? null);
  const drawn = useMemo(
    () => sampleOf(marks.length, tickCapacityOf(height ?? FALLBACK_HEIGHT), [...actives, indexOf(focused), indexOf(previewed)]),
    [marks, height, actives, focused, previewed, indexOf],
  );

  // Moving focus to a tick that is drawn only after this render (a sampled-out one is kept by `focused`).
  useEffect(() => {
    const id = pendingFocus.current;
    if (id === null) return;
    pendingFocus.current = null;
    ticks.current.get(id)?.focus();
  });

  // Alt+ArrowDown pins a card that may be open already (a focus opened it): the first row takes focus. A card that mounts now does it in `RailCard`.
  useEffect(() => {
    if (!cardFocus.current || state.kind !== RailKind.PinnedOpen) return;
    const row = card.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    if (row === null || row === undefined) return;
    cardFocus.current = false;
    row.focus();
  });

  const clearTimers = (): void => {
    if (openTimer.current !== null) clearTimeout(openTimer.current);
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    openTimer.current = null;
    closeTimer.current = null;
  };
  const leaveSoon = (): void => {
    if (openTimer.current !== null) clearTimeout(openTimer.current);
    openTimer.current = null;
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      send({ type: RailEventType.PointerLeft });
    }, CLOSE_DELAY_MS);
  };
  const enterTick = (turnId: string, event: ReactPointerEvent): void => {
    if (event.pointerType === "touch") return;
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    closeTimer.current = null;
    hovered.current = turnId;
    if (isOpen(stateRef.current)) {
      send({ type: RailEventType.TickHover, turnId });
      return;
    }
    if (openTimer.current !== null) clearTimeout(openTimer.current);
    openTimer.current = setTimeout(() => {
      openTimer.current = null;
      if (hovered.current !== null) send({ type: RailEventType.TickHover, turnId: hovered.current });
    }, OPEN_DELAY_MS);
  };
  const enterCard = (): void => {
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    closeTimer.current = null;
    send({ type: RailEventType.CardEntered });
  };

  /** Focus goes back to the tick of a card that closed, without opening it again. */
  const returnFocus = (turnId: string | null): void => {
    const tick = turnId === null ? undefined : ticks.current.get(turnId);
    if (tick === undefined) return;
    quietFocus.current = true;
    tick.focus();
    quietFocus.current = false;
  };

  const reach = (turnId: string, target: JumpTarget): void => {
    onReveal(turnId);
    jumpTo({ turnId, target });
  };
  const pick = (turnId: string, target: JumpTarget): void => {
    clearTimers();
    send({ type: RailEventType.RowPicked });
    reach(turnId, target);
    returnFocus(turnId);
  };

  const move = (turnId: string): void => {
    setFocused(turnId);
    pendingFocus.current = turnId;
  };
  const onToolbarKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const current = indexOf(document.activeElement instanceof HTMLElement ? (document.activeElement.dataset["turnId"] ?? null) : null);
    if (current < 0) return;
    const to = event.key === "ArrowUp" ? current - 1 : event.key === "ArrowDown" && !event.altKey ? current + 1 : event.key === "Home" ? 0 : event.key === "End" ? marks.length - 1 : null;
    if (event.altKey && event.key === "ArrowDown") {
      event.preventDefault();
      cardFocus.current = true;
      send({ type: RailEventType.TickOpenKey, turnId: marks[current]!.turnId });
      return;
    }
    if (to === null) return;
    event.preventDefault();
    const next = marks[Math.min(marks.length - 1, Math.max(0, to))];
    if (next !== undefined) move(next.turnId);
  };

  const storedShown = useMemo(() => marks.find((mark) => mark.turnId === previewed), [marks, previewed]);
  const shown = liveMark?.turnId === previewed ? liveMark : storedShown;
  const lastShown = useRef<RailMark | undefined>(undefined);
  if (shown !== undefined) lastShown.current = shown;
  const open = isOpen(state) && shown !== undefined;

  if (marks.length < 2) return null;
  return (
    <div ref={region} data-slot="message-rail-region" style={{ bottom: inset }} className="pointer-events-none absolute inset-y-0 right-4 z-10 flex w-6 items-center @max-xl/chat:hidden">
      <div
        ref={toolbar}
        role="toolbar"
        aria-orientation="vertical"
        aria-label="Message navigation"
        data-slot="message-rail"
        className="pointer-events-auto flex w-full flex-col items-end"
        onKeyDown={onToolbarKey}
        onPointerLeave={(event) => event.pointerType !== "touch" && leaveSoon()}
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (next instanceof Node && (event.currentTarget.contains(next) || card.current?.contains(next))) return;
          if (isOpen(stateRef.current)) send({ type: RailEventType.FocusLeft });
        }}
      >
        {drawn.map((index) => {
          const base = marks[index]!;
          const mark = liveMark?.turnId === base.turnId ? liveMark : base;
          const isActive = actives.includes(index);
          return (
            <button
              key={mark.turnId}
              ref={(element) => {
                if (element === null) ticks.current.delete(mark.turnId);
                else ticks.current.set(mark.turnId, element);
              }}
              type="button"
              data-slot="message-rail-tick"
              data-turn-id={mark.turnId}
              data-active={isActive ? "true" : undefined}
              data-previewed={mark.turnId === previewed ? "true" : undefined}
              aria-label={`Turn ${index + 1} of ${marks.length}: ${mark.title}`}
              aria-current={index === active ? "true" : undefined}
              tabIndex={mark.turnId === stopId ? 0 : -1}
              className="group/tick flex h-[11px] w-6 shrink-0 cursor-pointer items-center justify-end rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
              onPointerEnter={(event) => enterTick(mark.turnId, event)}
              onPointerDown={(event) => {
                hovered.current = event.pointerType === "touch" ? null : mark.turnId;
                tapped.current = event.pointerType === "touch";
              }}
              onFocus={(event) => {
                setFocused(mark.turnId);
                if (quietFocus.current || !focusVisible(event.currentTarget)) return;
                send({ type: RailEventType.TickFocus, turnId: mark.turnId });
              }}
              onClick={() => {
                const touch = tapped.current;
                tapped.current = false;
                if (touch) {
                  send({ type: RailEventType.TickPressed, turnId: mark.turnId, touch: true });
                  return;
                }
                clearTimers();
                send({ type: RailEventType.TickPressed, turnId: mark.turnId, touch: false });
                reach(mark.turnId, JumpTarget.User);
              }}
            >
              <span className="block h-0.5 w-3 rounded-full bg-foreground/18 transition-[width,background-color] duration-150 group-hover/tick:bg-foreground/50 group-data-[active=true]/tick:w-4 group-data-[active=true]/tick:bg-foreground/30 group-data-[previewed=true]/tick:bg-foreground/50 motion-reduce:transition-none" />
            </button>
          );
        })}
      </div>
      <Popover
        open={open}
        onOpenChange={(next, details) => {
          if (next) return;
          const before = stateRef.current;
          if (details.reason === "escape-key") {
            send({ type: RailEventType.Escape });
            if (before.kind === RailKind.PinnedOpen) returnFocus(before.turnId);
            return;
          }
          if (isOpen(before)) send({ type: RailEventType.FocusLeft });
        }}
      >
        <PopoverContent
          anchor={previewed === null ? null : (ticks.current.get(previewed) ?? null)}
          side="left"
          align="center"
          sideOffset={CARD_OFFSET}
          initialFocus={false}
          finalFocus={false}
          ref={card}
          data-slot="message-rail-card"
          className="w-72 gap-0 p-1"
          onPointerEnter={enterCard}
          onPointerLeave={(event) => event.pointerType !== "touch" && leaveSoon()}
          onBlur={(event) => {
            const next = event.relatedTarget;
            if (next instanceof Node && (event.currentTarget.contains(next) || region.current?.contains(next))) return;
            if (isOpen(stateRef.current)) send({ type: RailEventType.FocusLeft });
          }}
        >
          {lastShown.current === undefined ? null : (
            <RailCard
              mark={lastShown.current}
              focusFirst={cardFocus}
              onPick={(target) => pick(lastShown.current!.turnId, target)}
              onTab={() => {
                const id = lastShown.current?.turnId ?? null;
                send({ type: RailEventType.FocusLeft });
                returnFocus(id);
              }}
            />
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}

type CardProps = {
  readonly mark: RailMark;
  /** Set by Alt+ArrowDown: the card takes focus (a hover does not move it). */
  readonly focusFirst: { current: boolean };
  readonly onPick: (target: JumpTarget) => void;
  readonly onTab: () => void;
};

const rowClass = "flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-left outline-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50";

/** The two rows of the card: "You" (what the person said) and "Assistant" (the final message). */
function RailCard({ mark, focusFirst, onPick, onTab }: CardProps): ReactNode {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusFirst.current) return;
    focusFirst.current = false;
    list.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [focusFirst]);
  const onKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Tab") {
      event.preventDefault();
      onTab();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = [...(list.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = rows[(at + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length];
    event.preventDefault();
    next?.focus();
  };
  return (
    <div ref={list} role="listbox" aria-label="Go to" className="flex flex-col" onKeyDown={onKey}>
      <button type="button" role="option" aria-selected={false} data-slot="message-rail-row" data-target={JumpTarget.User} aria-label={`Your message: ${mark.title}`} className={rowClass} onClick={() => onPick(JumpTarget.User)}>
        <span className="line-clamp-2 text-sm font-medium break-words">{mark.title}</span>
      </button>
      <button type="button" role="option" aria-selected={false} data-slot="message-rail-row" data-target={JumpTarget.Assistant} aria-label={mark.hasFinal ? `Assistant message: ${mark.preview}` : "Assistant message: none yet"} disabled={!mark.hasFinal} className={rowClass} onClick={() => onPick(JumpTarget.Assistant)}>
        <span className="line-clamp-3 min-h-5 text-sm text-muted-foreground break-words">{mark.preview}</span>
      </button>
    </div>
  );
}

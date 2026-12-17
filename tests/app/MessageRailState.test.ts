import { describe, expect, test } from "bun:test";

import { IDLE, RailEventType, RailKind, previewedOf, reduceRail } from "@agent-harness/app/features/chat/MessageRailState";
import type { RailEvent, RailState } from "@agent-harness/app/features/chat/MessageRailState";

// The card of the message rail: every state against every event (docs/APP.md, "Message navigation").

const LATCHED: RailState = { kind: RailKind.Idle, latched: true };
const hover = (turnId: string): RailState => ({ kind: RailKind.HoverOpen, turnId });
const pinned = (turnId: string): RailState => ({ kind: RailKind.PinnedOpen, turnId });
const ev = {
  hover: (turnId: string): RailEvent => ({ type: RailEventType.TickHover, turnId }),
  focus: (turnId: string): RailEvent => ({ type: RailEventType.TickFocus, turnId }),
  mouse: (turnId: string): RailEvent => ({ type: RailEventType.TickPressed, turnId, touch: false }),
  touch: (turnId: string): RailEvent => ({ type: RailEventType.TickPressed, turnId, touch: true }),
  key: (turnId: string): RailEvent => ({ type: RailEventType.TickOpenKey, turnId }),
  card: { type: RailEventType.CardEntered } as RailEvent,
  pick: { type: RailEventType.RowPicked } as RailEvent,
  left: { type: RailEventType.PointerLeft } as RailEvent,
  escape: { type: RailEventType.Escape } as RailEvent,
  blur: { type: RailEventType.FocusLeft } as RailEvent,
  hidden: { type: RailEventType.RailHidden } as RailEvent,
  marks: (...turnIds: string[]): RailEvent => ({ type: RailEventType.MarksChanged, turnIds }),
};

describe("the card of the rail", () => {
  const rows: readonly (readonly [string, RailState, RailEvent, RailState])[] = [
    ["idle: a hover opens the card of that turn", IDLE, ev.hover("a"), hover("a")],
    ["idle latched: a hover does not open it again", LATCHED, ev.hover("a"), LATCHED],
    ["idle: a focus-visible opens it", IDLE, ev.focus("a"), hover("a")],
    ["idle: a tap opens it and keeps it", IDLE, ev.touch("a"), pinned("a")],
    ["idle: a mouse press opens no card", IDLE, ev.mouse("a"), IDLE],
    ["idle latched: a mouse press keeps the latch", LATCHED, ev.mouse("a"), LATCHED],
    ["idle: Alt+ArrowDown opens it and keeps it", IDLE, ev.key("a"), pinned("a")],
    ["idle: the card was never entered", IDLE, ev.card, IDLE],
    ["idle: a pick is nothing", IDLE, ev.pick, IDLE],
    ["idle: leaving the rail is nothing", IDLE, ev.left, IDLE],
    ["idle latched: leaving the rail clears the latch", LATCHED, ev.left, IDLE],
    ["idle: Escape is nothing", IDLE, ev.escape, IDLE],
    ["idle: a blur is nothing", IDLE, ev.blur, IDLE],
    ["idle: a hidden rail is idle", LATCHED, ev.hidden, IDLE],
    ["idle: marks changing is nothing", IDLE, ev.marks("a"), IDLE],
    ["hover: another tick moves the one card", hover("a"), ev.hover("b"), hover("b")],
    ["hover: another focus moves the one card", hover("a"), ev.focus("b"), hover("b")],
    ["hover: the pointer enters the card, it stays", hover("a"), ev.card, pinned("a")],
    ["hover: a mouse press closes it (the rail jumps)", hover("a"), ev.mouse("a"), IDLE],
    ["hover: a tap pins it", hover("a"), ev.touch("b"), pinned("b")],
    ["hover: Alt+ArrowDown pins it", hover("a"), ev.key("a"), pinned("a")],
    ["hover: a pick closes it", hover("a"), ev.pick, IDLE],
    ["hover: the pointer left the rail and the card", hover("a"), ev.left, IDLE],
    ["hover: Escape closes it and latches", hover("a"), ev.escape, LATCHED],
    ["hover: focus left the rail", hover("a"), ev.blur, IDLE],
    ["hover: a hidden rail closes it", hover("a"), ev.hidden, IDLE],
    ["hover: the previewed turn is gone (stale)", hover("a"), ev.marks("b", "c"), IDLE],
    ["hover: the previewed turn is still there", hover("a"), ev.marks("a", "b"), hover("a")],
    ["pinned: the pointer went back to a tick", pinned("a"), ev.hover("b"), hover("b")],
    ["pinned: a focus on a tick shows that turn", pinned("a"), ev.focus("b"), hover("b")],
    ["pinned: entering the card again changes nothing", pinned("a"), ev.card, pinned("a")],
    ["pinned: a pick closes it", pinned("a"), ev.pick, IDLE],
    ["pinned: the pointer left", pinned("a"), ev.left, IDLE],
    ["pinned: Escape closes it, no latch", pinned("a"), ev.escape, IDLE],
    ["pinned: Tab or a blur out closes it", pinned("a"), ev.blur, IDLE],
    ["pinned: a mouse press closes it", pinned("a"), ev.mouse("a"), IDLE],
    ["pinned: a tap on a tick moves the pin", pinned("a"), ev.touch("b"), pinned("b")],
    ["pinned: a hidden rail closes it", pinned("a"), ev.hidden, IDLE],
    ["pinned: the previewed turn is gone (stale)", pinned("a"), ev.marks("b"), IDLE],
    ["pinned: another turn is gone, this one stays", pinned("a"), ev.marks("a"), pinned("a")],
  ];
  test.each(rows)("%s", (_name, state, event, next) => {
    expect(reduceRail(state, event)).toEqual(next);
  });

  test("only an open card has a previewed turn", () => {
    expect([previewedOf(IDLE), previewedOf(hover("a")), previewedOf(pinned("b"))]).toEqual([null, "a", "b"]);
  });
});

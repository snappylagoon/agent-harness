import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { useState } from "react";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load.
import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";

import { ChipRow } from "@agent-harness/app/features/models/ChipRow";
import type { ChipSpec } from "@agent-harness/app/features/models/ChipRow";

// happy-dom has no layout: the chip and row rects are mocked (a chip is 100px wide, the row is `ROW` wide, the row's scroll offset moves the chips).

releaseDom();

const CHIPS: readonly ChipSpec[] = ["favorites", "all", "one", "two", "three", "four"].map((id) => ({ id, label: id, mark: <span data-mark={id} /> }));
const proto = HTMLElement.prototype;
const original = proto.getBoundingClientRect;
const ownOriginal = Object.prototype.hasOwnProperty.call(proto, "getBoundingClientRect");
let rowWidth = 300;

beforeEach(() => {
  proto.getBoundingClientRect = function (this: HTMLElement) {
    if (this.getAttribute("data-slot") === "fade-scroll" && this.querySelector("[data-chip]") !== null) {
      return { left: 0, right: rowWidth, top: 0, bottom: 30, width: rowWidth, height: 30, x: 0, y: 0, toJSON: () => ({}) };
    }
    const id = this.getAttribute("data-chip");
    const at = id === null ? -1 : CHIPS.findIndex((chip) => chip.id === id);
    return at < 0 ? original.call(this) : { left: at * 100, right: at * 100 + 90, top: 0, bottom: 30, width: 90, height: 30, x: at * 100, y: 0, toJSON: () => ({}) };
  };
});
afterEach(() => {
  // An own property left on HTMLElement.prototype would hide the Element.prototype stub of the files that run later in the process.
  if (ownOriginal) {
    proto.getBoundingClientRect = original;
  } else {
    delete (proto as unknown as Record<string, unknown>).getBoundingClientRect;
  }
  cleanup();
});

function Harness({ onPick }: { onPick?: (id: string) => void }) {
  const [value, setValue] = useState("all");
  return <ChipRow chips={CHIPS} value={value} onSelect={(id) => { setValue(id); onPick?.(id); }} marks chipClassName="chip" />;
}

describe("ChipRow", () => {
  test("a disabled chip is never picked, a trailing mark shows after its label, and the overflow button carries the given name", () => {
    rowWidth = 300;
    const picked: string[] = [];
    const chips: readonly ChipSpec[] = CHIPS.map((chip) => (chip.id === "one" ? { ...chip, disabled: true, hint: "Sign in first", trailing: <span data-trailing="one" /> } : chip));
    const view = render(<ChipRow chips={chips} value="all" onSelect={(id) => picked.push(id)} marks chipClassName="chip" overflowLabel="More harnesses" />);
    const one = view.container.querySelector<HTMLElement>("[data-chip=one]")!;
    expect(one.getAttribute("aria-disabled")).toBe("true");
    expect(one.querySelector("[data-trailing]")).not.toBeNull();
    fireEvent.click(one);
    expect(picked).toEqual([]);
    fireEvent.click(view.container.querySelector<HTMLElement>("[data-chip=two]")!);
    expect(picked).toEqual(["two"]);
    expect(view.container.querySelector("[data-chip-overflow]")?.getAttribute("aria-label")).toBe("More harnesses: 3 hidden");
  });

  test("the row is one line: no wrap class on the chips or the scroller, and no scrollbar", () => {
    const view = render(<Harness />);
    const group = view.getByRole("group", { name: "Filter models" });
    expect(group.className).not.toContain("flex-wrap");
    expect(group.className).toContain("flex-nowrap");
    expect(group.parentElement!.className).toContain("scrollbar-none");
    expect(group.parentElement!.className).toContain("overflow-x-auto");
  });

  test.each<[what: string, width: number, count: number | null]>([
    ["chips cut off: the button carries their count (chips 4, 5 and 6 reach past 300)", 300, 3],
    ["every chip fits: no button", 700, null],
  ])("%s", (_what, width, count) => {
    rowWidth = width;
    const view = render(<Harness />);
    const button = view.queryByRole("button", { name: /More providers/ });
    if (count === null) {
      expect(button).toBeNull();
    } else {
      expect(button!.textContent).toBe(String(count));
      expect(button!.getAttribute("aria-label")).toBe(`More providers: ${count} hidden`);
    }
  });

  test("the count follows the scroll position", async () => {
    rowWidth = 300;
    const view = render(<Harness />);
    expect(view.getByRole("button", { name: /More providers/ }).textContent).toBe("3");
    rowWidth = 100; // the row shrinks to one chip: five are cut off
    fireEvent.scroll(view.getByRole("group", { name: "Filter models" }).parentElement!);
    await waitFor(() => expect(view.getByRole("button", { name: /More providers/ }).textContent).toBe("5"));
  });

  test("picking a chip from the list selects it, like a click on the chip", async () => {
    rowWidth = 300;
    const picked: string[] = [];
    const view = render(<Harness onPick={(id) => picked.push(id)} />);
    fireEvent.click(view.getByRole("button", { name: /More providers/ }));
    const list = await waitFor(() => within(document.body).getByRole("menu", { name: "More providers" }));
    expect(within(list).getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual(CHIPS.map((chip) => chip.label));
    expect(within(list).getByRole("menuitemradio", { name: "all" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(list).getByRole("menuitemradio", { name: "three" }));
    await waitFor(() => expect(picked).toEqual(["three"]));
    await waitFor(() => expect(view.getByRole("button", { name: "three" }).getAttribute("aria-pressed")).toBe("true"));
  });
});

test("the form-field row (marks off) draws no mark in its chips; the list keeps them, and a chip with iconOnly keeps its own", async () => {
  rowWidth = 300;
  const view = render(<ChipRow chips={[{ id: "star", label: "Favorites", mark: <span data-mark="star" />, iconOnly: true }, ...CHIPS]} value="all" onSelect={() => undefined} marks={false} chipClassName="chip" />);
  const group = view.getByRole("group", { name: "Filter models" });
  expect(within(group).getAllByRole("button").length).toBe(CHIPS.length + 1);
  expect([...group.querySelectorAll("[data-mark]")].map((mark) => mark.getAttribute("data-mark"))).toEqual(["star"]);
  fireEvent.click(view.getByRole("button", { name: /More providers/ }));
  const list = await waitFor(() => within(document.body).getByRole("menu", { name: "More providers" }));
  expect(list.querySelectorAll("[data-mark]").length).toBe(CHIPS.length + 1);
});

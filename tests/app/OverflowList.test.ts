import "./DomRegister";

import { afterEach, describe, expect, test } from "bun:test";

import { NO_ROW, anchorBelow, bindOverflowList, nextRow, opensWithKey } from "@agent-harness/app/features/layout/OverflowList";

// The overflow list of a tab strip (the button with the count and the popover of hidden tabs): the pure moves, then the wiring over markup the way the library draws it.

describe("nextRow", () => {
  test.each([
    ["down from none", NO_ROW, "ArrowDown", 3, 0],
    ["down in the middle", 0, "ArrowDown", 3, 1],
    ["down stops at the last", 2, "ArrowDown", 3, 2],
    ["up from none", NO_ROW, "ArrowUp", 3, 2],
    ["up stops at the first", 0, "ArrowUp", 3, 0],
    ["home", 2, "Home", 3, 0],
    ["end", 0, "End", 3, 2],
    ["another key stays", 1, "a", 3, 1],
    ["no rows", NO_ROW, "ArrowDown", 0, NO_ROW],
  ] as const)("%s", (_name, row, key, count, expected) => {
    expect(nextRow(row, key, count)).toBe(expected);
  });

  test.each([["Enter", true], [" ", true], ["ArrowDown", true], ["Escape", false], ["a", false]] as const)("%j opens the list: %j", (key, opens) => {
    expect(opensWithKey(key)).toBe(opens);
  });

  test("the list is anchored on the lower left corner of the button", () => {
    expect(anchorBelow({ left: 12, bottom: 40 })).toEqual({ x: 12, y: 40 });
  });
});

/** The markup and the click handler of the library's free overflow list: a div button, and a popover with the hidden tabs appended to `.dv-popover-anchor` at the click. */
function fakeStrip(titles: string[]) {
  const root = document.createElement("div");
  root.innerHTML = `<div class="dv-popover-anchor"></div><div class="dv-right-actions-container"></div>`;
  document.body.append(root);
  const picked: string[] = [];
  const clicks: { x: number; y: number }[] = [];
  const trigger = document.createElement("div");
  trigger.className = "dv-tabs-overflow-dropdown-root";
  trigger.textContent = String(titles.length);
  trigger.addEventListener("click", (event) => {
    clicks.push({ x: event.clientX, y: event.clientY });
    const list = document.createElement("div");
    list.className = "dv-tabs-overflow-container";
    for (const title of titles) {
      const row = document.createElement("div");
      row.className = "dv-tab";
      row.textContent = title;
      row.addEventListener("click", () => {
        picked.push(title);
        root.querySelector(".dv-popover-anchor")!.replaceChildren();
      });
      list.append(row);
    }
    const wrapper = document.createElement("div");
    wrapper.append(list);
    root.querySelector(".dv-popover-anchor")!.replaceChildren(wrapper);
  });
  root.querySelector(".dv-right-actions-container")!.append(trigger);
  return { root, trigger, picked, clicks, isOpen: () => root.querySelector(".dv-tabs-overflow-container") !== null };
}

const key = (target: Element, name: string): void => void target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("bindOverflowList", () => {
  let unbind = (): void => undefined;
  afterEach(() => {
    unbind();
    document.body.replaceChildren();
  });

  test("the button becomes a keyboard button", async () => {
    const strip = fakeStrip(["a", "b"]);
    unbind = bindOverflowList(strip.root, { onOpen: () => undefined, onClose: () => undefined });
    expect([strip.trigger.tabIndex, strip.trigger.getAttribute("role")]).toEqual([0, "button"]);
  });

  test("a click opens the list anchored under the button and reports it open, then closed", async () => {
    const strip = fakeStrip(["a", "b"]);
    const seen: string[] = [];
    unbind = bindOverflowList(strip.root, { onOpen: () => seen.push("open"), onClose: () => seen.push("close") });
    strip.trigger.getBoundingClientRect = () => ({ left: 30, bottom: 40 }) as DOMRect;
    strip.trigger.click();
    await settle();
    expect(strip.clicks).toEqual([{ x: 30, y: 40 }]);
    expect(strip.isOpen()).toBe(true);
    strip.root.querySelector(".dv-popover-anchor")!.replaceChildren(); // Escape or an outside click: the library removes the list
    await settle();
    expect(seen).toEqual(["open", "close"]);
  });

  test("the keyboard opens the list on the first row, the arrows move and Enter picks", async () => {
    const strip = fakeStrip(["a", "b", "c"]);
    unbind = bindOverflowList(strip.root, { onOpen: () => undefined, onClose: () => undefined });
    strip.trigger.focus();
    key(strip.trigger, "Enter");
    await settle();
    expect(document.activeElement?.textContent).toBe("a");
    key(document.activeElement!, "ArrowDown");
    key(document.activeElement!, "ArrowDown");
    key(document.activeElement!, "ArrowUp");
    key(document.activeElement!, "Enter");
    await settle();
    expect(strip.picked).toEqual(["b"]);
    expect(strip.isOpen()).toBe(false);
  });
});

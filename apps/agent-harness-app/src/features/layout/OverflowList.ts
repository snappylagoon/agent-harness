// The overflow list of a tab strip: the count button the library shows when tabs do not fit, and the popover of the hidden tabs it opens.
// The library opens the list at the pointer and gives its button no keyboard reach, so this adds the two: the list opens under the button (click or Enter/Space/ArrowDown),
// the arrows move over the rows, Enter picks one, Escape or a click outside closes it and the focus returns to the button.
//
//   Closed --open (click, Enter, Space, ArrowDown on the button)--> Open(row: none | n)
//   Open --ArrowDown / ArrowUp / Home / End--> Open(row: n')   Open --Enter on a row--> Closed (the library activates the tab)
//   Open --Escape, outside pointer, a row picked, resize--> Closed (the library removes the list; the observer below sees it)

import { STRIP, measureStrip, setStripMode, stripModeOf } from "./TabStripFit";

export const OVERFLOW = { trigger: ".dv-tabs-overflow-dropdown-root", list: ".dv-tabs-overflow-container", rows: ".dv-tab", popover: ".dv-popover-anchor" } as const;

export const NO_ROW = -1;
const OPEN_KEYS = ["Enter", " ", "ArrowDown"];
const MOVE_KEYS = ["ArrowDown", "ArrowUp", "Home", "End"];

/** Where the list is anchored: the lower left corner of the button, so it opens under it (the library takes a point, which a click gives as the pointer's). */
export const anchorBelow = (rect: { readonly left: number; readonly bottom: number }): { readonly x: number; readonly y: number } => ({ x: rect.left, y: rect.bottom });

/** The row the arrows land on, from the current one (NO_ROW when none is) among `count` rows; the keys that do not move return the same row. */
export function nextRow(row: number, key: string, count: number): number {
  if (count <= 0) return NO_ROW;
  switch (key) {
    case "ArrowDown":
      return row === NO_ROW ? 0 : Math.min(row + 1, count - 1);
    case "ArrowUp":
      return row === NO_ROW ? count - 1 : Math.max(row - 1, 0);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return row;
  }
}

export const opensWithKey = (key: string): boolean => OPEN_KEYS.includes(key);

const asElement = (target: EventTarget | null): Element | null => (target !== null && "closest" in target ? (target as Element) : null);

export type OverflowHooks = {
  /** The list is on screen: the native browser surfaces are to be hidden under it. */
  readonly onOpen: () => void;
  /** The list is gone. */
  readonly onClose: () => void;
};

/** Wire the overflow lists under `root` (the dock's root element); returns what removes it again. */
export function bindOverflowList(root: HTMLElement, hooks: OverflowHooks): () => void {
  const ours = new WeakSet<Event>();
  let list: HTMLElement | null = null;
  let trigger: HTMLElement | null = null;
  let popoverWatch: MutationObserver | null = null;

  const rows = (): HTMLElement[] => (list === null ? [] : [...list.querySelectorAll<HTMLElement>(OVERFLOW.rows)]);
  const focusRow = (row: number): void => {
    const all = rows();
    all.forEach((one, at) => one.setAttribute("aria-selected", String(at === row)));
    all[row]?.focus();
  };

  const closed = (): void => {
    popoverWatch?.disconnect();
    popoverWatch = null;
    list = null;
    trigger?.setAttribute("aria-expanded", "false");
    if (document.activeElement === document.body) trigger?.focus({ preventScroll: true }); // Escape or a pick; a click elsewhere keeps its own focus
    trigger = null;
    hooks.onClose();
  };

  const opened = (opener: HTMLElement, viaKey: boolean): void => {
    const popover = root.querySelector<HTMLElement>(OVERFLOW.popover);
    list = popover?.querySelector<HTMLElement>(OVERFLOW.list) ?? null;
    if (popover === null || list === null) return;
    trigger = opener;
    opener.setAttribute("aria-expanded", "true");
    list.setAttribute("role", "listbox");
    rows().forEach((one) => {
      one.tabIndex = -1;
      one.setAttribute("role", "option");
    });
    hooks.onOpen();
    popoverWatch = new MutationObserver(() => {
      if (!popover.isConnected || popover.querySelector(OVERFLOW.list) === null) closed();
    });
    popoverWatch.observe(popover, { childList: true });
    if (viaKey) focusRow(nextRow(NO_ROW, "ArrowDown", rows().length));
  };

  // A click on the button opens the list under it: the library's own handler is given a click anchored on the button, not the one the pointer made.
  const onClick = (event: MouseEvent): void => {
    const button = asElement(event.target)?.closest<HTMLElement>(OVERFLOW.trigger) ?? null;
    if (button === null) return;
    if (ours.has(event)) {
      queueMicrotask(() => opened(button, event.detail === 0));
      return;
    }
    event.stopPropagation();
    const at = anchorBelow(button.getBoundingClientRect());
    const anchored = new MouseEvent("click", { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, detail: event.detail });
    ours.add(anchored);
    button.dispatchEvent(anchored);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    const inList = asElement(event.target)?.closest(OVERFLOW.list) ?? null;
    if (inList !== null && list !== null) {
      const all = rows();
      const current = all.findIndex((one) => one === document.activeElement);
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation(); // the library closes the list on Enter before the row is picked
        all[current]?.click();
        return;
      }
      if (MOVE_KEYS.includes(event.key)) {
        event.preventDefault();
        focusRow(nextRow(current, event.key, all.length));
      }
      return;
    }
    const button = asElement(event.target)?.closest<HTMLElement>(OVERFLOW.trigger) ?? null;
    if (button === null || !opensWithKey(event.key)) return;
    event.preventDefault();
    event.stopPropagation(); // the list opens during this keydown: the library's Enter-closes-it listener must not see it
    button.click(); // detail 0: the keyboard's click, which the handler above anchors and answers by focusing the first row
  };

  // The library draws the button as a div; it is made a button for the keyboard and for assistive technology.
  const tag = (button: Element): void => {
    if (!(button instanceof HTMLElement) || button.hasAttribute("tabindex")) return;
    button.tabIndex = 0;
    button.setAttribute("role", "button");
    button.setAttribute("aria-haspopup", "listbox");
    button.setAttribute("aria-expanded", "false");
  };
  const tagAll = (): void => root.querySelectorAll(OVERFLOW.trigger).forEach(tag);
  const watch = new MutationObserver((changes) => {
    refit();
    for (const change of changes) {
      for (const node of change.addedNodes) {
        if (node instanceof Element && (node.matches(OVERFLOW.trigger) || node.querySelector(OVERFLOW.trigger) !== null)) tagAll();
      }
    }
  });
  // The same watch measures each strip for the "+" (`TabStripFit.ts`): a tab or an action added or removed, or a strip, its tab list or a tab resized, may change whether the tabs fit.
  const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => refit());
  const refit = (): void => {
    root.querySelectorAll<HTMLElement>(STRIP.strip).forEach((strip) => {
      sizes?.observe(strip);
      strip.querySelectorAll(`${STRIP.tabs}, ${STRIP.tabs} > *`).forEach((part) => sizes?.observe(part));
      const measure = measureStrip(strip);
      if (measure !== null) setStripMode(strip, stripModeOf(measure));
    });
  };
  watch.observe(root, { childList: true, subtree: true });
  tagAll();
  refit();
  root.addEventListener("click", onClick, true);
  root.addEventListener("keydown", onKeyDown);
  return () => {
    watch.disconnect();
    sizes?.disconnect();
    popoverWatch?.disconnect();
    root.removeEventListener("click", onClick, true);
    root.removeEventListener("keydown", onKeyDown);
  };
}

import { STRIP } from "./TabStripFit";

// Keep the active tab of every strip in the middle of the tab list, when the list scrolls.
// The library scrolls an active tab into view only to the left edge and only at the moment it is activated: a strip that is not laid out yet
// (a dock that was hidden, a route that was just entered) keeps the tab out of sight, as the "7" count showed with the open session hidden.
//
//   state    event                                                  next
//   idle     a tab became active, or the dock mounted               pending
//   pending  every strip with an active tab is measurable           idle (each such tab was centred once)
//   pending  a strip has no width yet                               pending (the strip's resize is the next try; nothing polls)
//   pending  a newer activation                                     pending (one try per frame, the last tab wins)
// A tab that is already centred, or a list that does not scroll, stays as it is. The person's own scrolling is never undone: only an activation moves the list.

/** The scroll offset that puts the middle of a tab in the middle of the viewport, kept inside the content: 0 when the list does not scroll. */
export function centerOffset(measure: { readonly viewport: number; readonly content: number; readonly tabStart: number; readonly tabSize: number }): number {
  const wanted = measure.tabStart + measure.tabSize / 2 - measure.viewport / 2;
  return Math.min(Math.max(0, wanted), Math.max(0, measure.content - measure.viewport));
}

export const ACTIVE_TAB = ".dv-tab.dv-active-tab";

/** The element that scrolls the tabs: the nearest ancestor of the tab, below the strip, that has more content than room. */
function scroller(tab: HTMLElement, strip: HTMLElement): HTMLElement | null {
  for (let at = tab.parentElement; at !== null && at !== strip.parentElement; at = at.parentElement) {
    if (at.scrollWidth > at.clientWidth + 1) return at;
    if (at === strip) break;
  }
  return null;
}

export type RevealResult = "centered" | "waiting" | "none";

/** Centre the active tab of one strip. `waiting` when the strip has no width yet (try again at its next resize); `none` when there is nothing to move. */
export function revealActiveTab(strip: HTMLElement, smooth: boolean): RevealResult {
  const tab = strip.querySelector<HTMLElement>(ACTIVE_TAB);
  if (tab === null) return "none";
  if (strip.clientWidth === 0) return "waiting";
  const list = scroller(tab, strip);
  if (list === null) return "none";
  const box = list.getBoundingClientRect();
  const at = tab.getBoundingClientRect();
  const left = centerOffset({ viewport: list.clientWidth, content: list.scrollWidth, tabStart: list.scrollLeft + at.left - box.left, tabSize: at.width });
  if (Math.abs(left - list.scrollLeft) < 1) return "none";
  if (typeof list.scrollTo === "function") list.scrollTo({ left, behavior: smooth ? "smooth" : "auto" });
  else list.scrollLeft = left;
  return "centered";
}

const reducedMotion = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Watch the dock under `root`: every tab that becomes active, and the first layout, is centred in its strip. Returns what stops it. */
export function bindTabReveal(root: HTMLElement): () => void {
  let pending = false;
  let frame = 0;
  let first = true;
  const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => { if (pending) schedule(); });

  const attempt = (): void => {
    frame = 0;
    if (!pending) return;
    let waiting = false;
    root.querySelectorAll<HTMLElement>(STRIP.strip).forEach((strip) => {
      sizes?.observe(strip);
      if (revealActiveTab(strip, !first && !reducedMotion()) === "waiting") waiting = true;
    });
    pending = waiting;
    if (!waiting) first = false;
  };
  const schedule = (): void => {
    if (frame === 0) frame = requestAnimationFrame(attempt);
  };
  const request = (): void => {
    pending = true;
    schedule();
  };

  // A class change on a tab is the activation; the library also scrolls then, so the centring runs a frame later and wins.
  const watch = new MutationObserver((changes) => {
    const tabTouched = (node: Node): boolean => node instanceof Element && (node.matches(".dv-tab") || node.querySelector(".dv-tab") !== null);
    if (changes.some((change) => (change.type === "attributes" ? change.target instanceof Element && change.target.classList.contains("dv-tab") : [...change.addedNodes].some(tabTouched)))) request();
  });
  watch.observe(root, { attributes: true, attributeFilter: ["class"], subtree: true, childList: true });
  request();
  return () => {
    watch.disconnect();
    sizes?.disconnect();
    if (frame !== 0) cancelAnimationFrame(frame);
    pending = false;
  };
}

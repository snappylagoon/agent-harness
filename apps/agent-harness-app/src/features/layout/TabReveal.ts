import { STRIP } from "./TabStripFit";


export function centerOffset(measure: { readonly viewport: number; readonly content: number; readonly tabStart: number; readonly tabSize: number }): number {
  const wanted = measure.tabStart + measure.tabSize / 2 - measure.viewport / 2;
  return Math.min(Math.max(0, wanted), Math.max(0, measure.content - measure.viewport));
}

export const ACTIVE_TAB = ".dv-tab.dv-active-tab";

function scroller(tab: HTMLElement, strip: HTMLElement): HTMLElement | null {
  for (let at = tab.parentElement; at !== null && at !== strip.parentElement; at = at.parentElement) {
    if (at.scrollWidth > at.clientWidth + 1) return at;
    if (at === strip) break;
  }
  return null;
}

export type RevealResult = "centered" | "waiting" | "none";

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

export const reducedMotion = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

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

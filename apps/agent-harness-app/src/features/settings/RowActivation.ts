// When a click on a table row or a grid card means "open it" (docs/APP.md, "Settings collections"). A row is not a tab stop: its name link or button stays the keyboard
// way in, and the click on the rest of the row is the pointer's shortcut to the same thing. So the click must leave alone everything that has its own job.

/** What has its own click: a click that starts inside one of these is theirs, not the row's. */
export const INTERACTIVE = 'a, button, input, select, textarea, summary, label, [role="checkbox"], [role="switch"], [role="menuitem"], [data-no-row-click]';

/** The part of a click event the guard reads (a React mouse event fits). */
export type ActivationEvent = { readonly target: EventTarget | null; readonly currentTarget: Element };

/** True when the click is the row's own: not on an interactive element inside it, not an event that came through a portal, and not the end of a text selection. */
export function rowActivates(event: ActivationEvent): boolean {
  const { target, currentTarget } = event;
  if (!(target instanceof Element) || !currentTarget.contains(target)) {
    return false;
  }
  const inner = target.closest(INTERACTIVE);
  if (inner !== null && currentTarget.contains(inner)) {
    return false;
  }
  const selection = typeof window === "undefined" ? null : window.getSelection();
  return selection === null || selection.isCollapsed || selection.toString() === "";
}

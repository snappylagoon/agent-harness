
export const INTERACTIVE = 'a, button, input, select, textarea, summary, label, [role="checkbox"], [role="switch"], [role="menuitem"], [data-no-row-click]';

export type ActivationEvent = { readonly target: EventTarget | null; readonly currentTarget: Element };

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

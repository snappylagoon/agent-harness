export const DisclosureChoice = { Default: "default", Expanded: "expanded", Collapsed: "collapsed" } as const;
export type DisclosureChoice = (typeof DisclosureChoice)[keyof typeof DisclosureChoice];

export const DisclosureEventKind = { Toggled: "toggled", Pressed: "pressed", SelectionChanged: "selection_changed" } as const;

/** `selected` is the session the list marks as current when this row's tree holds it, else null. */
export type Disclosure = { readonly choice: DisclosureChoice; readonly selected: string | null };

export type DisclosureEvent =
  | { readonly kind: typeof DisclosureEventKind.Toggled; readonly byDefault: boolean }
  | { readonly kind: typeof DisclosureEventKind.Pressed }
  | { readonly kind: typeof DisclosureEventKind.SelectionChanged; readonly selected: string | null | undefined };

export const isExpanded = ({ choice }: Disclosure, byDefault: boolean): boolean =>
  choice === DisclosureChoice.Default ? byDefault : choice === DisclosureChoice.Expanded;

/** Selecting a session of the tree drops the hand-made choice, so the default (expanded for its root) applies again. */
export function disclosureTransition(state: Disclosure, event: DisclosureEvent): Disclosure {
  switch (event.kind) {
    case DisclosureEventKind.Toggled:
      return { ...state, choice: isExpanded(state, event.byDefault) ? DisclosureChoice.Collapsed : DisclosureChoice.Expanded };
    case DisclosureEventKind.Pressed:
      return state.choice === DisclosureChoice.Default ? state : { ...state, choice: DisclosureChoice.Default };
    case DisclosureEventKind.SelectionChanged:
      // undefined: no chat tab has the focus, so nothing new was selected.
      if (event.selected === undefined || event.selected === state.selected) return state;
      return { choice: event.selected === null ? state.choice : DisclosureChoice.Default, selected: event.selected };
  }
}

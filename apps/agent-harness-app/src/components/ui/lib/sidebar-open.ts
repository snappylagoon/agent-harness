// The left sidebar's open state with the settings route: one pure reducer, owned by SidebarProvider.
//
// State: `open` (what is drawn) and `forced` (it is open only because the settings route was entered while it was collapsed).
//
//   state              event                  next state
//   closed             EnterSettings          open, forced
//   open (forced)      EnterSettings          unchanged (stale: already in settings)
//   open (own)         EnterSettings          unchanged (it was open before; leaving keeps it)
//   open, forced       LeaveSettings          closed (what the person had before)
//   any other          LeaveSettings          unchanged
//   any                UserSet(open)          open = the choice, forced = false (the person decides: nothing is restored or reopened)

export const SidebarOpenEventKind = { EnterSettings: "enter_settings", LeaveSettings: "leave_settings", UserSet: "user_set" } as const;
export type SidebarOpenEventKind = (typeof SidebarOpenEventKind)[keyof typeof SidebarOpenEventKind];

export type SidebarOpenState = { readonly open: boolean; readonly forced: boolean };

export type SidebarOpenEvent =
  | { readonly kind: typeof SidebarOpenEventKind.EnterSettings }
  | { readonly kind: typeof SidebarOpenEventKind.LeaveSettings }
  | { readonly kind: typeof SidebarOpenEventKind.UserSet; readonly open: boolean };

export function reduceSidebarOpen(state: SidebarOpenState, event: SidebarOpenEvent): SidebarOpenState {
  switch (event.kind) {
    case SidebarOpenEventKind.EnterSettings:
      return state.open ? state : { open: true, forced: true };
    case SidebarOpenEventKind.LeaveSettings:
      return state.forced ? { open: false, forced: false } : state;
    case SidebarOpenEventKind.UserSet:
      return { open: event.open, forced: false };
  }
}

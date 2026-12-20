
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

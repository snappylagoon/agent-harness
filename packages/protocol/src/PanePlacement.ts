/**
 * Where a new pane goes, relative to the focused group or to a given pane (docs/specs/DOCK_WORKSPACE_PLAN.md, D13.5). The one home of the closed list:
 * the agent tool `terminal_open` takes it as `placement`, the `app.pane` plugin api as `placement`, and the app's `placePane` implements it. The wire
 * value is the string (snake_case). Browser-safe: no imports.
 */
export const PanePlacement = { Beside: "beside", Below: "below", Tab: "tab", NewGroup: "new_group" } as const;
export type PanePlacement = (typeof PanePlacement)[keyof typeof PanePlacement];
export const PANE_PLACEMENTS = Object.values(PanePlacement) as [PanePlacement, ...PanePlacement[]];

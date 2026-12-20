export const PanePlacement = { Beside: "beside", Below: "below", Tab: "tab", NewGroup: "new_group" } as const;
export type PanePlacement = (typeof PanePlacement)[keyof typeof PanePlacement];
export const PANE_PLACEMENTS = Object.values(PanePlacement) as [PanePlacement, ...PanePlacement[]];

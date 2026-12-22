
export const ModelKey = {
  RowToStar: "row_to_star",
  StarToRow: "star_to_row",
  PickFirst: "pick_first",
  ChipToList: "chip_to_list",
  Walk: "walk",
  Pass: "pass",
} as const;
export type ModelKey = (typeof ModelKey)[keyof typeof ModelKey];

export type KeyFocus = { readonly onRow: boolean; readonly onStar: boolean; readonly onChip: boolean; readonly onRail?: boolean; readonly onSearch: boolean; readonly hasRows: boolean };

export function modelKeyOf(key: string, focus: KeyFocus): ModelKey {
  switch (key) {
    case "ArrowRight":
      if (focus.onRail === true) {
        return ModelKey.ChipToList;
      }
      return focus.onRow ? ModelKey.RowToStar : ModelKey.Pass;
    case "ArrowLeft":
      return focus.onStar ? ModelKey.StarToRow : ModelKey.Pass;
    case "Enter":
      return focus.onSearch && focus.hasRows ? ModelKey.PickFirst : ModelKey.Pass;
    case "ArrowDown":
      if (focus.onChip && focus.onRail !== true) {
        return ModelKey.ChipToList;
      }
      return focus.onSearch || focus.onRow || focus.onStar ? ModelKey.Walk : ModelKey.Pass;
    case "ArrowUp":
      return focus.onSearch || focus.onRow || focus.onStar ? ModelKey.Walk : ModelKey.Pass;
    default:
      return ModelKey.Pass;
  }
}

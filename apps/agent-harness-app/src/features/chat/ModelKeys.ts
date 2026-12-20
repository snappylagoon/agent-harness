
export const ModelKey = {
  RowToStar: "row_to_star",
  StarToRow: "star_to_row",
  PickFirst: "pick_first",
  ChipToList: "chip_to_list",
  Walk: "walk",
  Pass: "pass",
} as const;
export type ModelKey = (typeof ModelKey)[keyof typeof ModelKey];

export type KeyFocus = { readonly onRow: boolean; readonly onStar: boolean; readonly onChip: boolean; readonly onSearch: boolean; readonly hasRows: boolean };

export function modelKeyOf(key: string, focus: KeyFocus): ModelKey {
  switch (key) {
    case "ArrowRight":
      return focus.onRow ? ModelKey.RowToStar : ModelKey.Pass;
    case "ArrowLeft":
      return focus.onStar ? ModelKey.StarToRow : ModelKey.Pass;
    case "Enter":
      return focus.onSearch && focus.hasRows ? ModelKey.PickFirst : ModelKey.Pass;
    case "ArrowDown":
      if (focus.onChip) {
        return ModelKey.ChipToList;
      }
      return focus.onSearch || focus.onRow || focus.onStar ? ModelKey.Walk : ModelKey.Pass;
    case "ArrowUp":
      return focus.onSearch || focus.onRow || focus.onStar ? ModelKey.Walk : ModelKey.Pass;
    default:
      return ModelKey.Pass;
  }
}

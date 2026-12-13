// The keys of the model picker (besides Ctrl+1 to Ctrl+4) as one decision: which action a key is, from where the focus is. The picker acts on it with a
// `switch`; nothing here touches the DOM.

export const ModelKey = {
  /** From a row to its star. */
  RowToStar: "row_to_star",
  /** From a star back to its row. */
  StarToRow: "star_to_row",
  /** Enter in the search box: choose the first row. */
  PickFirst: "pick_first",
  /** From a filter chip into the list. */
  ChipToList: "chip_to_list",
  /** Up or Down between the search box, the rows and their stars. */
  Walk: "walk",
  /** Not the picker's key. */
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

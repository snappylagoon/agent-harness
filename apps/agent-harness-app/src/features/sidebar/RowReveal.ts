import type { FocusEvent } from "react";
import { useReducer } from "react";

import { REST, RowEventKind, reduceRow, rowRevealed } from "./ProjectRowState";


export const REVEAL_ROW =
  "grid grid-cols-[minmax(0,1fr)_0px] items-center transition-[grid-template-columns] duration-150 ease-out data-[reveal=true]:grid-cols-[minmax(0,1fr)_var(--chrome-control-height)] motion-reduce:transition-none [@media(hover:none)]:grid-cols-[minmax(0,1fr)_var(--chrome-control-height)]";

export const REVEAL_PINNED_ROW =
  "grid grid-cols-[0px_minmax(0,1fr)_0px] items-center transition-[grid-template-columns] duration-150 ease-out data-[reveal=true]:grid-cols-[var(--chrome-control-height)_minmax(0,1fr)_var(--chrome-control-height)] motion-reduce:transition-none [@media(hover:none)]:grid-cols-[var(--chrome-control-height)_minmax(0,1fr)_var(--chrome-control-height)]";

export const REVEAL_ROW_WIDE =
  "grid grid-cols-[minmax(0,1fr)_var(--chrome-control-height)_0px] items-center transition-[grid-template-columns] duration-150 ease-out data-[reveal=true]:grid-cols-[minmax(0,1fr)_var(--chrome-control-height)_var(--chrome-control-height)] motion-reduce:transition-none [@media(hover:none)]:grid-cols-[minmax(0,1fr)_var(--chrome-control-height)_var(--chrome-control-height)]";

export const REVEAL_CELL =
  "flex min-w-0 justify-end overflow-hidden opacity-0 transition-opacity duration-150 ease-out data-[reveal=true]:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100";

export const keyboardFocused = (target: EventTarget): boolean => {
  try {
    return (target as Element).matches(":focus-visible");
  } catch {
    return false;
  }
};

export type RowReveal = {
  readonly revealed: boolean;
  readonly rowProps: {
    readonly "data-reveal": boolean;
    readonly onPointerEnter: () => void;
    readonly onPointerLeave: () => void;
    readonly onFocus: (event: FocusEvent<HTMLElement>) => void;
    readonly onBlur: (event: FocusEvent<HTMLElement>) => void;
  };
  readonly onMenuOpenChange: (open: boolean) => void;
  readonly onDialogOpenChange: (open: boolean) => void;
  readonly reset: () => void;
};

export function useRowReveal(): RowReveal {
  const [state, dispatch] = useReducer(reduceRow, REST);
  const revealed = rowRevealed(state);
  return {
    revealed,
    rowProps: {
      "data-reveal": revealed,
      onPointerEnter: () => dispatch({ kind: RowEventKind.PointerEnter }),
      onPointerLeave: () => dispatch({ kind: RowEventKind.PointerLeave }),
      onFocus: (event) => {
        if (keyboardFocused(event.target)) {
          dispatch({ kind: RowEventKind.KeyboardFocus });
        }
      },
      onBlur: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          dispatch({ kind: RowEventKind.FocusLeave });
        }
      },
    },
    onMenuOpenChange: (open) => dispatch({ kind: open ? RowEventKind.MenuOpen : RowEventKind.MenuClose }),
    onDialogOpenChange: (open) => dispatch({ kind: open ? RowEventKind.DialogOpen : RowEventKind.DialogClose }),
    reset: () => dispatch({ kind: RowEventKind.ProjectLost }),
  };
}

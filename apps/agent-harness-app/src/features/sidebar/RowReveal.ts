import type { FocusEvent } from "react";
import { useReducer } from "react";

import { REST, RowEventKind, reduceRow, rowRevealed } from "./ProjectRowState";

// The one reveal mechanism of a sidebar row with trailing buttons: the project selector's Settings button and a session row's More options
// button. The row is a grid (`REVEAL_ROW`): the content and a column of `--chrome-control-height` that is 0px at rest; the hover-revealed
// button sits in `REVEAL_CELL`. A session row with sub-agents keeps its sub-agent toggle always visible in its own control-width column
// (`REVEAL_ROW_WIDE`), while More options still slides open beside it. One `data-reveal` attribute (from `ProjectRowState.ts`) opens the
// revealed column while the content shrinks and the button fades in, with the same 150 ms ease-out; `prefers-reduced-motion` turns both off,
// and where there is no hover (touch) the revealed button is always there.

/** The row: the content column shrinks while the button column opens. */
export const REVEAL_ROW =
  "grid grid-cols-[minmax(0,1fr)_0px] items-center transition-[grid-template-columns] duration-150 ease-out data-[reveal=true]:grid-cols-[minmax(0,1fr)_var(--chrome-control-height)] motion-reduce:transition-none [@media(hover:none)]:grid-cols-[minmax(0,1fr)_var(--chrome-control-height)]";

/** The row with an always-visible sub-agent toggle and a hover-revealed More options button: the toggle keeps one control width while More options opens beside it. */
export const REVEAL_ROW_WIDE =
  "grid grid-cols-[minmax(0,1fr)_var(--chrome-control-height)_0px] items-center transition-[grid-template-columns] duration-150 ease-out data-[reveal=true]:grid-cols-[minmax(0,1fr)_var(--chrome-control-height)_var(--chrome-control-height)] motion-reduce:transition-none [@media(hover:none)]:grid-cols-[minmax(0,1fr)_var(--chrome-control-height)_var(--chrome-control-height)]";

/** The buttons' column: clipped while closed, fading in as it opens. */
export const REVEAL_CELL =
  "flex min-w-0 justify-end overflow-hidden opacity-0 transition-opacity duration-150 ease-out data-[reveal=true]:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100";

/** Keyboard focus (`:focus-visible`) reveals the button; the focus a menu gives back to its trigger after a mouse close does not. */
export const keyboardFocused = (target: EventTarget): boolean => {
  try {
    return (target as Element).matches(":focus-visible");
  } catch {
    return false; // no :focus-visible (every shipped webview has it): only the pointer reveals
  }
};

export type RowReveal = {
  readonly revealed: boolean;
  /** Spread on the row element (with `data-reveal`). */
  readonly rowProps: {
    readonly "data-reveal": boolean;
    readonly onPointerEnter: () => void;
    readonly onPointerLeave: () => void;
    readonly onFocus: (event: FocusEvent<HTMLElement>) => void;
    readonly onBlur: (event: FocusEvent<HTMLElement>) => void;
  };
  /** For the menu of the button: it keeps the layout it opened with. */
  readonly onMenuOpenChange: (open: boolean) => void;
  /** For a dialog the button opens: it keeps the layout while open and the row goes back to rest when it closes. */
  readonly onDialogOpenChange: (open: boolean) => void;
  /** The row's own reset (the project selector loses its project). */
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

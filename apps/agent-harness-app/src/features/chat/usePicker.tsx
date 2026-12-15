import { Suspense, lazy, useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import type { ChangeEvent, KeyboardEvent, ReactNode, RefObject } from "react";

import { assertNever } from "@agent-harness/client-sdk";
import { useCommandList, useSkillList } from "./Menus";
import { loadState } from "../../client/LoadState";
import { MentionScope } from "./MentionSyntax";
import { RowKind, commandRow, filterRows, mergedRows, rowsForScope, skillRow } from "./PickerEntries";
import type { PickerRow } from "./PickerEntries";
import { CLOSED, ChoiceKind, PickerEventType, PickerKey, PickerKind, PickerSource, PickerTrigger, choiceOf, insertToken, isSkillShortcut, pickerKeyOf, reducePicker, settleIndex } from "./PickerState";
import type { KeyFacts } from "./PickerState";

// The composer's `/` and `$` pickers wired to the box: the state machine (PickerState), the lists (loaded when a picker opens), the keys the box
// hands over before Enter is looked at, and the popover (a lazy chunk, drawn only while a picker is open).

const ComposerContextMenuPicker = lazy(() => import("./ComposerContextMenuPicker"));

const factsOf = (event: KeyboardEvent<HTMLElement>): KeyFacts => ({
  key: event.key,
  shiftKey: event.shiftKey,
  ctrlKey: event.ctrlKey,
  metaKey: event.metaKey,
  altKey: event.altKey,
  composing: event.nativeEvent.isComposing || event.keyCode === 229,
});

export type UsePickerOptions = {
  readonly sessionId: string | null;
  readonly box: RefObject<HTMLTextAreaElement | null>;
  /** The element the popover sits above (the whole input group). */
  readonly anchor: HTMLElement | null;
  readonly draft: string;
  readonly setDraft: (text: string) => void;
  /** Run a command line now (the choice of a command that needs no arguments). Undefined: nothing runs here (the landing). */
  readonly run?: (text: string) => void;
};

export type UsePicker = {
  /** Props for the message box: the combobox attributes while a picker is open. */
  readonly boxProps: Record<string, string | boolean | undefined>;
  readonly onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  /** True when the picker took the key (the box then does nothing with it). */
  readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  readonly onBlur: () => void;
  /** The message is going: whatever picker is open is done. */
  readonly close: () => void;
  readonly popover: ReactNode;
  /** A picker is open (the context menu decides whether it may be drawn). */
  readonly open: boolean;
};

export function usePicker({ sessionId, box, anchor, draft, setDraft, run }: UsePickerOptions): UsePicker {
  const [state, dispatch] = useReducer(reducePicker, CLOSED);
  const [active, setActive] = useState<{ readonly item: string; readonly list: string } | null>(null);
  const popupId = useId();
  const after = useRef<number | null>(null);
  const report = useCallback((ids: { readonly item: string; readonly list: string } | null): void => setActive((before) => (before?.item === ids?.item && before?.list === ids?.list ? before : ids)), []);
  const open = state.kind === PickerKind.Open ? state : null;
  // The `/` list holds the commands and the skills (`/skill:` and `/cmd:` narrow it); `$` and the shortcut hold the skills.
  const wantsCommands = open?.trigger === PickerTrigger.Commands && open.scope !== MentionScope.Skills;
  const wantsSkills = open?.trigger === PickerTrigger.Skills || (open?.trigger === PickerTrigger.Commands && open.scope !== MentionScope.Commands);
  const commands = useCommandList(sessionId, wantsCommands);
  const skills = useSkillList(wantsSkills);
  const source = wantsCommands ? commands : skills;

  const all: readonly PickerRow[] = useMemo(
    () => rowsForScope(MentionScope.All, { commands: wantsCommands ? (commands.data ?? []).map(commandRow) : [], skills: wantsSkills ? (skills.data ?? []).map(skillRow) : [], files: [] }),
    [wantsCommands, wantsSkills, commands.data, skills.data],
  );
  const rows = useMemo(() => (open?.trigger === PickerTrigger.Commands ? mergedRows(filterRows(all.filter((row) => row.kind === RowKind.Command), open.query), filterRows(all.filter((row) => row.kind === RowKind.Skill), open.query)) : filterRows(all, open?.query ?? "")), [all, open?.trigger, open?.query]);
  const selectable = useMemo(() => rows.map((row) => row.selectable), [rows]);
  const index = open === null ? -1 : settleIndex(open.index, selectable);
  const status = loadState(source);

  // The caret goes after an inserted token once React has put the new text in the box.
  useEffect(() => {
    if (after.current !== null && box.current !== null) {
      box.current.focus();
      box.current.setSelectionRange(after.current, after.current);
      after.current = null;
    }
  }, [draft, box]);

  const choose = useCallback(
    (row: PickerRow, how: typeof PickerKey.Choose | typeof PickerKey.Insert): void => {
      if (open === null || !row.selectable) {
        return;
      }
      const choice = choiceOf(open.trigger, row, how, run !== undefined);
      dispatch({ type: PickerEventType.Chosen });
      switch (choice.kind) {
        case ChoiceKind.Insert: {
          const caret = open.source === PickerSource.Shortcut ? open.anchor : (box.current?.selectionStart ?? draft.length);
          const next = insertToken(draft, open.anchor, caret, choice.token);
          after.current = next.caret;
          setDraft(next.text);
          box.current?.focus();
          return;
        }
        case ChoiceKind.Run:
          box.current?.focus();
          run?.(choice.text);
          return;
        default:
          return assertNever(choice, "picker choice");
      }
    },
    [open, box, draft, setDraft, run],
  );

  /** Arrows, Enter, Tab and Esc of an open picker; the same for the box and for the shortcut's search box. */
  const keyOf = (event: KeyboardEvent<HTMLElement>): boolean => {
    if (open === null) {
      return false;
    }
    const row = index >= 0 ? rows[index] : undefined;
    const key = pickerKeyOf(factsOf(event), row !== undefined);
    switch (key) {
      case PickerKey.Next:
      case PickerKey.Previous:
        event.preventDefault();
        dispatch({ type: PickerEventType.Moved, step: key === PickerKey.Next ? 1 : -1, selectable });
        return true;
      case PickerKey.Choose:
      case PickerKey.Insert:
        event.preventDefault();
        if (row !== undefined) {
          choose(row, key);
        }
        return true;
      case PickerKey.Close:
        event.preventDefault();
        event.stopPropagation();
        dispatch({ type: PickerEventType.Escape });
        box.current?.focus();
        return true;
      case PickerKey.Pass:
        return false;
      default:
        return assertNever(key, "picker key");
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (isSkillShortcut(factsOf(event))) {
      event.preventDefault();
      event.stopPropagation();
      dispatch({ type: PickerEventType.ShortcutOpened, caret: event.currentTarget.selectionStart });
      return true;
    }
    // A picker opened by the shortcut lives in its own search box.
    return open !== null && open.source === PickerSource.Typed ? keyOf(event) : false;
  };

  const onChange = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    setDraft(event.target.value);
    dispatch({ type: PickerEventType.TextChanged, draft: event.target.value, caret: event.target.selectionStart });
  };

  const boxProps: Record<string, string | boolean | undefined> =
    open === null
      ? {}
      : { role: "combobox", "aria-expanded": true, "aria-controls": popupId, "aria-autocomplete": "list", "aria-haspopup": "listbox", "aria-activedescendant": open.source === PickerSource.Typed ? active?.item : undefined };

  const popover =
    open === null ? null : (
      <Suspense fallback={null}>
        <ComposerContextMenuPicker
          anchor={anchor}
          trigger={open.trigger}
          source={open.source}
          query={open.query}
          rows={rows}
          status={status}
          index={index}
          popupId={popupId}
          onQuery={(query) => dispatch({ type: PickerEventType.Typed, query })}
          onChoose={(row) => choose(row, PickerKey.Choose)}
          onSearchKeyDown={(event) => {
            if (open.source === PickerSource.Shortcut) {
              keyOf(event);
            }
          }}
          onSearchBlur={() => dispatch({ type: PickerEventType.SearchBlurred })}
          onActive={report}
        />
      </Suspense>
    );

  return { boxProps, onChange, onKeyDown, onBlur: () => dispatch({ type: PickerEventType.BoxBlurred }), close: () => dispatch({ type: PickerEventType.Chosen }), popover, open: open !== null };
}

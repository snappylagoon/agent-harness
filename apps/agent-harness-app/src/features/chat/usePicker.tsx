import { Suspense, lazy, useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import type { ChangeEvent, KeyboardEvent, ReactNode, RefObject } from "react";

import type { ComposerBoxHandle } from "../editor/Controller";

import { useQueryClient } from "@tanstack/react-query";

import { assertNever } from "@agent-harness/client-sdk";
import { keys } from "../../client/Query";
import { useClient } from "../../client/ClientProvider";
import { findFiles, useCommandList, useSkillList } from "./Menus";
import { LoadState, loadState } from "../../client/LoadState";
import { EffectKind, IDLE, MENTION_WAIT_MS, SearchEventType, SearchKind, SearchViewKind, reduceSearch, searchView } from "./MentionSearchState";
import type { SearchEvent, SearchState } from "./MentionSearchState";
import { MentionScope } from "./MentionSyntax";
import { RowKind, commandRow, fileRow, filterRows, mergedRows, rowsForScope, skillRow } from "./PickerEntries";
import type { PickerRow } from "./PickerEntries";
import { CLOSED, ChoiceKind, PickerEventType, PickerKey, PickerKind, PickerSource, PickerTrigger, choiceOf, commandInDraft, insertToken, isSkillShortcut, pickerKeyOf, pickerRowsOf, reducePicker, settleIndex, withoutToken } from "./PickerState";
import type { KeyFacts } from "./PickerState";

// The composer's `/` and `$` pickers wired to the box: the state machine (PickerState), the lists (loaded when a picker opens), the keys the box
// hands over before Enter is looked at, and the popover (a lazy chunk, drawn only while a picker is open).

const ComposerContextMenuPicker = lazy(() => import("./ComposerContextMenuPicker"));

const clearTimer = (timer: RefObject<ReturnType<typeof setTimeout> | null>): void => {
  if (timer.current !== null) {
    clearTimeout(timer.current);
    timer.current = null;
  }
};

/** The load state of the lists a picker shows together: loading if any is, failed if any failed, else loaded (empty when all are). */
function listState(lists: readonly Parameters<typeof loadState>[0][]): LoadState {
  const states = lists.map(loadState);
  if (states.includes(LoadState.Loading)) return LoadState.Loading;
  if (states.includes(LoadState.Failed)) return LoadState.Failed;
  return lists.length > 0 && lists.every((list) => Array.isArray(list.data) && list.data.length === 0) ? LoadState.Empty : states.includes(LoadState.Refreshing) ? LoadState.Refreshing : LoadState.Ready;
}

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
  readonly box: RefObject<ComposerBoxHandle | null>;
  /** The element the popover sits above (the whole input group). */
  readonly anchor: HTMLElement | null;
  readonly draft: string;
  readonly setDraft: (text: string) => void;
  /** Run a command line now (the choice of a command that needs no arguments). `keepDraft`: the token was in the middle of the text, so the rest of the draft stays. The landing uses the same command path; a missing callback only inserts text. */
  readonly run?: (text: string, keepDraft: boolean) => void;
};

export type UsePicker = {
  /** The paths picked in this box (`@file` and `@folder` rows), with whether each is a folder: what the pills validate a path token against. */
  readonly picked: ReadonlyMap<string, boolean>;
  /** Props for the message box: the combobox attributes while a picker is open. */
  readonly boxProps: Record<string, string | boolean | undefined>;
  readonly onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  /** The same for a box that is not a textarea: the new text and the caret in it. */
  readonly onText: (text: string, caret: number) => void;
  /** Only the caret moved (no text change): a picker whose token the caret left closes. */
  readonly onCaret: (text: string, caret: number) => void;
  /** True when the picker took the key (the box then does nothing with it). */
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => boolean;
  readonly onBlur: () => void;
  /** The message is going: whatever picker is open is done. */
  readonly close: () => void;
  readonly popover: ReactNode;
  /** A picker is open (the context menu decides whether it may be drawn). */
  readonly open: boolean;
};

export function usePicker({ sessionId, box, anchor, draft, setDraft, run }: UsePickerOptions): UsePicker {
  const [state, dispatch] = useReducer(reducePicker, CLOSED);
  const [picked, setPicked] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [active, setActive] = useState<{ readonly item: string; readonly list: string } | null>(null);
  const popupId = useId();
  const client = useClient();
  const queries = useQueryClient();
  const [search, setSearch] = useState<SearchState>(IDLE);
  const searchRef = useRef<SearchState>(IDLE);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ sessionId });
  latest.current = { sessionId };
  const after = useRef<number | null>(null);
  const report = useCallback((ids: { readonly item: string; readonly list: string } | null): void => setActive((before) => (before?.item === ids?.item && before?.list === ids?.list ? before : ids)), []);
  const open = state.kind === PickerKind.Open ? state : null;
  // The `/` list holds the commands and the skills (`/skill:` and `/cmd:` narrow it); `$` and the shortcut hold the skills.
  const wantsCommands = open?.trigger === PickerTrigger.Commands && open.scope !== MentionScope.Skills;
  const wantsSkills = open?.trigger === PickerTrigger.Skills || (open?.trigger === PickerTrigger.Commands && open.scope !== MentionScope.Commands);
  const commands = useCommandList(sessionId, wantsCommands);
  const skills = useSkillList(wantsSkills);

  const all: readonly PickerRow[] = useMemo(
    () => rowsForScope(MentionScope.All, { commands: wantsCommands ? (commands.data ?? []).map(commandRow) : [], skills: wantsSkills ? (skills.data ?? []).map(skillRow) : [], files: [] }),
    [wantsCommands, wantsSkills, commands.data, skills.data],
  );
  const view = useMemo(() => searchView(search), [search]);
  const hits = view.kind === SearchViewKind.List || view.kind === SearchViewKind.Loading ? view.items : null;
  const rows = useMemo(() => (open?.trigger === PickerTrigger.Mention ? rowsForScope(open.scope, { commands: [], skills: [], files: (hits ?? []).map(fileRow) }) : open?.trigger === PickerTrigger.Commands ? mergedRows(filterRows(all.filter((row) => row.kind === RowKind.Command), open.query), filterRows(all.filter((row) => row.kind === RowKind.Skill), open.query)) : filterRows(all, open?.query ?? "")), [all, open?.trigger, open?.scope, open?.query, hits]);
  const selectable = useMemo(() => rows.map((row) => row.selectable), [rows]);
  const index = open === null ? -1 : settleIndex(open.index, selectable);
  const status = listState(open?.trigger === PickerTrigger.Mention ? [] : [...(wantsCommands ? [commands] : []), ...(wantsSkills ? [skills] : [])]);

  /** The one way the search moves: the reducer answers, the hook runs the effect (the wait timer, the request, a cancel). */
  const step = useCallback(
    (event: SearchEvent): void => {
      const { state: next, effect } = reduceSearch(searchRef.current, event);
      searchRef.current = next;
      setSearch(next);
      if (event.type === SearchEventType.QueryChanged || effect.kind === EffectKind.Cancel) {
        clearTimer(timer);
      }
      if (event.type === SearchEventType.QueryChanged && next.kind === SearchKind.Waiting) {
        const ticket = next.ticket;
        timer.current = setTimeout(() => step({ type: SearchEventType.WaitElapsed, ticket }), MENTION_WAIT_MS);
      }
      if (effect.kind !== EffectKind.StartRequest) {
        return;
      }
      const { ticket, query, scope } = effect;
      const id = latest.current.sessionId;
      if (id === null) {
        step({ type: SearchEventType.Loaded, ticket, items: [] }); // no session, no folders to search
        return;
      }
      const kind = scope === MentionScope.Files ? "file" : scope === MentionScope.Folders ? "folder" : null;
      findFiles(queries, client, id, kind, query).then(
        (found) => step({ type: SearchEventType.Loaded, ticket, items: found.items }),
        (error: unknown) => step({ type: SearchEventType.Failed, ticket, error: error instanceof Error ? error.message : String(error) }),
      );
    },
    [client, queries],
  );

  // The picker is the source of the search: a new `@` query starts a wait, anything else (or no picker) ends it.
  const mention = open?.trigger === PickerTrigger.Mention ? open : null;
  const mentionScope = mention?.scope;
  const mentionQuery = mention?.query;
  useEffect(() => {
    if (mentionScope === undefined || mentionQuery === undefined) {
      step({ type: SearchEventType.Closed });
      return;
    }
    step({ type: SearchEventType.QueryChanged, query: mentionQuery, scope: mentionScope, listing: true });
  }, [mentionScope, mentionQuery, step]);
  useEffect(() => () => clearTimer(timer), []);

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
      // A command line runs only from the start of the message: a token with text before it is "in the middle".
      const leading = open.source === PickerSource.Shortcut || draft.slice(0, open.anchor).trim() === "";
      const caret = open.source === PickerSource.Shortcut ? open.anchor : (box.current?.selectionStart ?? draft.length);
      const choice = choiceOf(open.trigger, row, how, run !== undefined, leading);
      dispatch({ type: PickerEventType.Chosen });
      switch (choice.kind) {
        case ChoiceKind.Insert: {
          if (row.path !== "" && (row.kind === RowKind.File || row.kind === RowKind.Folder)) {
            const path = row.path;
            const folder = row.kind === RowKind.Folder;
            setPicked((before) => (before.get(path) === folder ? before : new Map(before).set(path, folder)));
          }
          const next = insertToken(draft, open.anchor, caret, choice.token);
          after.current = next.caret;
          setDraft(next.text);
          box.current?.focus();
          return;
        }
        case ChoiceKind.Run: {
          if (choice.inline) {
            const rest = withoutToken(draft, open.anchor, caret);
            after.current = rest.caret;
            setDraft(rest.text);
          }
          box.current?.focus();
          run?.(choice.text, choice.inline);
          return;
        }
        case ChoiceKind.Lead: {
          const next = commandInDraft(withoutToken(draft, open.anchor, caret).text, choice.name);
          after.current = next.caret;
          setDraft(next.text);
          box.current?.focus();
          return;
        }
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
    const source = open.trigger === PickerTrigger.Mention ? ({ from: "search", view: view.kind } as const) : ({ from: "list", status } as const);
    const key = pickerKeyOf(factsOf(event), pickerRowsOf(row !== undefined, source));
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
      case PickerKey.Hold:
        event.preventDefault();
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

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): boolean => {
    if (isSkillShortcut(factsOf(event))) {
      event.preventDefault();
      event.stopPropagation();
      dispatch({ type: PickerEventType.ShortcutOpened, caret: box.current?.selectionStart ?? draft.length });
      return true;
    }
    // A picker opened by the shortcut lives in its own search box.
    return open !== null && open.source === PickerSource.Typed ? keyOf(event) : false;
  };

  /** The names of the commands and skills, when both lists are already cached (no request is made for them); undefined until then. */
  const knownNames = (): readonly string[] | undefined => {
    const commandItems = queries.getQueryData<readonly { readonly name: string }[]>(keys.commands.list(sessionId));
    const skillItems = queries.getQueryData<readonly { readonly name: string }[]>(keys.commands.skills);
    return commandItems === undefined || skillItems === undefined ? undefined : [...commandItems, ...skillItems].map((item) => item.name);
  };
  const onText = (text: string, caret: number): void => {
    setDraft(text);
    dispatch({ type: PickerEventType.TextChanged, draft: text, caret, known: knownNames() });
  };
  const onCaret = (text: string, caret: number): void => dispatch({ type: PickerEventType.CaretMoved, draft: text, caret, known: knownNames() });
  const onChange = (event: ChangeEvent<HTMLTextAreaElement>): void => onText(event.target.value, event.target.selectionStart);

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
          lists={status}
          search={open.trigger === PickerTrigger.Mention ? view : null}
          onRetry={() => step({ type: SearchEventType.Retry })}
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

  return { picked, boxProps, onChange, onText, onCaret, onKeyDown, onBlur: () => dispatch({ type: PickerEventType.BoxBlurred }), close: () => dispatch({ type: PickerEventType.Chosen }), popover, open: open !== null };
}

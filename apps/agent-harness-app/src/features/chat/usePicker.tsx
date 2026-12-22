import { Suspense, lazy, useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import type { ChangeEvent, KeyboardEvent, ReactNode, RefObject } from "react";

import type { ComposerBoxHandle } from "../editor/Controller";
import { attachmentLinkToken, tokenText } from "../editor/AttachmentTokens";

import { useQueryClient } from "@tanstack/react-query";

import { assertNever } from "@agent-harness/client-sdk";
import { keys } from "../../client/Query";
import { useClient } from "../../client/ClientProvider";
import { useSessionFiles } from "../attachments/useSessionFiles";
import { attachmentTokenKindOf } from "./ComposerTokens";
import { findFiles, useCommandList, useSkillList, useUserPromptList } from "./Menus";
import { LoadState, loadState } from "../../client/LoadState";
import { EffectKind, IDLE, MENTION_WAIT_MS, SearchEventType, SearchKind, SearchViewKind, reduceSearch, searchView } from "./MentionSearchState";
import type { SearchEvent, SearchState } from "./MentionSearchState";
import { MentionScope } from "./MentionSyntax";
import {
  RowKind,
  commandRow,
  fileRow,
  filterRows,
  mergedRows,
  rowsForScope,
  sessionAttachmentRow,
  skillRow,
  stagedAttachmentRow,
  userPromptRow,
} from "./PickerEntries";
import type { PickerRow } from "./PickerEntries";
import {
  CLOSED,
  ChoiceKind,
  PickerEventType,
  PickerKey,
  PickerKind,
  PickerSource,
  PickerTrigger,
  choiceOf,
  commandInDraft,
  insertToken,
  isFilePickerTrigger,
  isSkillShortcut,
  pickerKeyOf,
  pickerRowsOf,
  reducePicker,
  settleIndex,
  withoutToken,
} from "./PickerState";
import type { KeyFacts } from "./PickerState";
import { fileKey, reusedReceiptOf } from "./SendSteps";
import type { ReusedFileReceipt } from "./SendSteps";


const ComposerContextMenuPicker = lazy(() => import("./ComposerContextMenuPicker"));

const clearTimer = (timer: RefObject<ReturnType<typeof setTimeout> | null>): void => {
  if (timer.current !== null) {
    clearTimeout(timer.current);
    timer.current = null;
  }
};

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
  readonly projectId?: string | null;
  readonly box: RefObject<ComposerBoxHandle | null>;
  readonly anchor: HTMLElement | null;
  readonly draft: string;
  readonly setDraft: (text: string) => void;
  readonly draftFiles?: readonly File[];
  readonly wikilinks?: boolean;
  readonly onReuseSessionFile?: (receipt: ReusedFileReceipt) => { readonly number: number; readonly id: string; readonly name: string };
  readonly run?: (text: string, keepDraft: boolean) => void;
};

export type UsePicker = {
  readonly picked: ReadonlyMap<string, boolean>;
  readonly boxProps: Record<string, string | boolean | undefined>;
  readonly onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  readonly onText: (text: string, caret: number) => void;
  readonly onCaret: (text: string, caret: number) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => boolean;
  readonly onBlur: () => void;
  readonly close: () => void;
  readonly popover: ReactNode;
  readonly open: boolean;
};

export function usePicker({ sessionId, projectId = null, box, anchor, draft, setDraft, draftFiles = [], wikilinks = false, onReuseSessionFile, run }: UsePickerOptions): UsePicker {
  const [state, dispatch] = useReducer(reducePicker, CLOSED);
  const [picked, setPicked] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [active, setActive] = useState<{ readonly item: string; readonly list: string } | null>(null);
  const popupId = useId();
  const client = useClient();
  const queries = useQueryClient();
  const [search, setSearch] = useState<SearchState>(IDLE);
  const searchRef = useRef<SearchState>(IDLE);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ sessionId, projectId });
  latest.current = { sessionId, projectId };
  const after = useRef<number | null>(null);
  const report = useCallback((ids: { readonly item: string; readonly list: string } | null): void => setActive((before) => (before?.item === ids?.item && before?.list === ids?.list ? before : ids)), []);
  const open = state.kind === PickerKind.Open ? state : null;
  const isFileMode = open !== null && isFilePickerTrigger(open.trigger, open.scope);

  const wantsSkills =
    open !== null &&
    !isFileMode &&
    (open.trigger === PickerTrigger.Skills || (open.trigger === PickerTrigger.Commands && (open.scope === MentionScope.All || open.scope === MentionScope.Skills)));
  const wantsPrompts =
    open !== null &&
    !isFileMode &&
    (open.trigger === PickerTrigger.Prompts || (open.trigger === PickerTrigger.Commands && (open.scope === MentionScope.All || open.scope === MentionScope.Prompts)));
  const wantsCommands =
    open !== null &&
    !isFileMode &&
    open.trigger === PickerTrigger.Commands &&
    (open.scope === MentionScope.All || open.scope === MentionScope.Commands);

  const commands = useCommandList(sessionId, wantsCommands);
  const prompts = useUserPromptList(sessionId, wantsPrompts);
  const skills = useSkillList(wantsSkills);
  const sessionFiles = useSessionFiles(isFileMode ? sessionId : null);

  const attachmentRows = useMemo(() => {
    if (!isFileMode || open?.scope === MentionScope.Folders) return [];
    const stagedIds = new Set(draftFiles.map((file) => reusedReceiptOf(file)?.id).filter((id): id is string => id !== undefined));
    const staged = draftFiles.map((file, idx) => stagedAttachmentRow(file, idx));
    const uploaded = sessionFiles.files.filter((file) => !stagedIds.has(file.id)).map(sessionAttachmentRow);
    return filterRows([...staged, ...uploaded], open?.query ?? "");
  }, [isFileMode, open?.scope, open?.query, draftFiles, sessionFiles.files]);

  const view = useMemo(() => searchView(search), [search]);
  const hits = view.kind === SearchViewKind.List || view.kind === SearchViewKind.Loading ? view.items : null;

  const rows: readonly PickerRow[] = useMemo(() => {
    if (open === null) return [];
    if (isFileMode) {
      return rowsForScope(open.scope, {
        skills: [],
        prompts: [],
        commands: [],
        attachments: attachmentRows,
        files: (hits ?? []).map(fileRow),
      });
    }
    const skillRows = wantsSkills ? filterRows((skills.data ?? []).map(skillRow), open.query) : [];
    const promptRows = wantsPrompts ? filterRows((prompts.data ?? []).map(userPromptRow), open.query) : [];
    const commandRows = wantsCommands ? filterRows((commands.data ?? []).map(commandRow), open.query) : [];
    return mergedRows(skillRows, promptRows, commandRows);
  }, [open, isFileMode, attachmentRows, hits, wantsSkills, wantsPrompts, wantsCommands, skills.data, prompts.data, commands.data]);

  const selectable = useMemo(() => rows.map((row) => row.selectable), [rows]);
  const index = open === null ? -1 : settleIndex(open.index, selectable);
  const status = listState(
    isFileMode ? [] : [...(wantsSkills ? [skills] : []), ...(wantsPrompts ? [prompts] : []), ...(wantsCommands ? [commands] : [])],
  );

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
      const { sessionId, projectId } = latest.current;
      const target = sessionId !== null ? { sessionId } : projectId === null ? null : { projectId };
      if (target === null) {
        step({ type: SearchEventType.Loaded, ticket, items: [] });
        return;
      }
      const kind = scope === MentionScope.Files ? "file" : scope === MentionScope.Folders ? "folder" : null;
      findFiles(queries, client, target, kind, query).then(
        (found) => step({ type: SearchEventType.Loaded, ticket, items: found.items }),
        (error: unknown) => step({ type: SearchEventType.Failed, ticket, error: error instanceof Error ? error.message : String(error) }),
      );
    },
    [client, queries],
  );

  const fileScope = isFileMode ? open?.scope : undefined;
  const fileQuery = isFileMode ? open?.query : undefined;
  useEffect(() => {
    if (fileScope === undefined || fileQuery === undefined) {
      step({ type: SearchEventType.Closed });
      return;
    }
    step({ type: SearchEventType.QueryChanged, query: fileQuery, scope: fileScope, listing: true });
  }, [sessionId, projectId, fileScope, fileQuery, step]);
  useEffect(() => () => clearTimer(timer), []);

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
      const leading = open.source === PickerSource.Shortcut || draft.slice(0, open.anchor).trim() === "";
      const caret = open.source === PickerSource.Shortcut ? open.anchor : (box.current?.selectionStart ?? draft.length);
      const choice = choiceOf(open.trigger, row, how, run !== undefined, leading, wikilinks);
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
        case ChoiceKind.Attachment: {
          let number = (choice.stagedIndex ?? -1) + 1;
          const stagedFile = choice.stagedIndex !== undefined ? draftFiles[choice.stagedIndex] : undefined;
          let attachmentId = stagedFile !== undefined ? fileKey(stagedFile) : "";
          let name = stagedFile?.name ?? row.name;
          let mediaType = stagedFile?.type ?? "";
          if (number <= 0 && choice.receipt !== undefined && onReuseSessionFile !== undefined) {
            const reused = onReuseSessionFile(choice.receipt);
            number = reused.number;
            attachmentId = reused.id;
            name = reused.name;
            mediaType = choice.receipt.mediaType;
          }
          if (number > 0) {
            const kind = attachmentTokenKindOf({ type: mediaType });
            const token = wikilinks && attachmentId !== "" ? `${attachmentLinkToken(attachmentId, name, kind)} ` : `${tokenText(number, kind)} `;
            const next = insertToken(draft, open.anchor, caret, token);
            after.current = next.caret;
            setDraft(next.text);
          }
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
    [open, box, draft, setDraft, draftFiles, wikilinks, onReuseSessionFile, run],
  );

  const keyOf = (event: KeyboardEvent<HTMLElement>): boolean => {
    if (open === null) {
      return false;
    }
    const row = index >= 0 ? rows[index] : undefined;
    const source = isFileMode ? ({ from: "search", view: view.kind } as const) : ({ from: "list", status } as const);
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
    return open !== null && open.source === PickerSource.Typed ? keyOf(event) : false;
  };

  const knownNames = (): readonly string[] | undefined => {
    const commandItems = queries.getQueryData<readonly { readonly name: string }[]>(keys.commands.list(sessionId));
    const promptItems = queries.getQueryData<readonly { readonly name: string }[]>(keys.userPrompts.list(sessionId));
    const skillItems = queries.getQueryData<readonly { readonly name: string }[]>(keys.commands.skills);
    return commandItems === undefined || promptItems === undefined || skillItems === undefined
      ? undefined
      : [...skillItems, ...promptItems, ...commandItems].map((item) => item.name);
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
          search={isFileMode ? view : null}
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

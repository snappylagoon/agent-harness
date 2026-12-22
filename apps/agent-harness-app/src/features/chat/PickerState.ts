import { assertNever } from "@agent-harness/client-sdk";

import { LoadState } from "../../client/LoadState";
import { caretReferenceWins, fileLinkToken, folderLinkToken, promptLinkToken, skillLinkToken } from "../editor/ReferenceTokens";
import { SearchViewKind } from "./MentionSearchState";
import { AT, BANG, MentionScope, SCOPE_PREFIXES, SLASH, isFileMentionScope, mentionToken, parseMention, promptToken } from "./MentionSyntax";


export const PickerTrigger = { Commands: "commands", Skills: "skills", Prompts: "prompts", Mention: "mention" } as const;
export type PickerTrigger = (typeof PickerTrigger)[keyof typeof PickerTrigger];

export const PickerSource = { Typed: "typed", Shortcut: "shortcut" } as const;
export type PickerSource = (typeof PickerSource)[keyof typeof PickerSource];

export const PickerKind = { Closed: "closed", Open: "open", Dismissed: "dismissed" } as const;
export type PickerKind = (typeof PickerKind)[keyof typeof PickerKind];

export type PickerState =
  | { readonly kind: typeof PickerKind.Closed }
  | {
      readonly kind: typeof PickerKind.Open;
      readonly trigger: PickerTrigger;
      readonly source: PickerSource;
      readonly anchor: number;
      readonly scope: MentionScope;
      readonly query: string;
      readonly index: number;
    }
  | { readonly kind: typeof PickerKind.Dismissed; readonly trigger: PickerTrigger; readonly anchor: number };

export const CLOSED: PickerState = { kind: PickerKind.Closed };


export type Detected = { readonly trigger: PickerTrigger; readonly anchor: number; readonly end: number; readonly scope: MentionScope; readonly query: string };

const SKILL_WORD = /^\$([A-Za-z][\w:-]*)?$/;
const SHELL_WORD = /^[A-Z0-9_]+$/;
const PROMPT_WORD = /^!([A-Za-z][\w:-]*)?$/;
const SLASH_SCOPE_KEYS = Object.keys(SCOPE_PREFIXES[SLASH]);

export function detectTrigger(draft: string, caret: number, known?: readonly string[]): Detected | null {
  const end = Math.max(0, Math.min(caret, draft.length));
  const before = draft.slice(0, end);
  const wordStart = before.search(/\S*$/);
  const word = before.slice(wordStart);
  if (word.startsWith(AT)) {
    return { trigger: PickerTrigger.Mention, anchor: wordStart, end, ...parseMention(AT, word.slice(1)) };
  }
  if (caretReferenceWins(draft, end)) {
    return null;
  }
  if (word.startsWith(SLASH)) {
    const parsed = parseMention(SLASH, word.slice(1));
    const found = { trigger: PickerTrigger.Commands, anchor: wordStart, end, ...parsed };
    if (parsed.scope !== MentionScope.All) {
      return found;
    }
    const wanted = found.query.toLowerCase();
    const matchesPrefix = SLASH_SCOPE_KEYS.some((prefix) => prefix.startsWith(wanted));
    return wordStart > 0 && known !== undefined && wanted !== "" && !matchesPrefix && !known.some((name) => name.toLowerCase().startsWith(wanted)) ? null : found;
  }
  if (word.startsWith(BANG) && PROMPT_WORD.test(word)) {
    return { trigger: PickerTrigger.Prompts, anchor: wordStart, end, scope: MentionScope.Prompts, query: word.slice(1) };
  }
  const skill = SKILL_WORD.exec(word);
  if (skill !== null && word.length >= 2 && !SHELL_WORD.test(word.slice(1))) {
    return { trigger: PickerTrigger.Skills, anchor: wordStart, end, scope: MentionScope.Skills, query: word.slice(1) };
  }
  return null;
}

export function insertToken(draft: string, anchor: number, caret: number, token: string): { readonly text: string; readonly caret: number } {
  const lead = anchor > 0 && !/\s/.test(draft[anchor - 1] ?? "") ? " " : "";
  const tail = draft.slice(caret);
  const text = /^\s/.test(tail) && token.endsWith(" ") ? token.slice(0, -1) : token;
  return { text: `${draft.slice(0, anchor)}${lead}${text}${tail}`, caret: anchor + lead.length + text.length };
}


export const PickerEventType = {
  TextChanged: "textChanged",
  CaretMoved: "caretMoved",
  ShortcutOpened: "shortcutOpened",
  Typed: "typed",
  Moved: "moved",
  Escape: "escape",
  BoxBlurred: "boxBlurred",
  SearchBlurred: "searchBlurred",
  Chosen: "chosen",
} as const;
export type PickerEventType = (typeof PickerEventType)[keyof typeof PickerEventType];

export type PickerEvent =
  | { readonly type: typeof PickerEventType.TextChanged; readonly draft: string; readonly caret: number; readonly known?: readonly string[] }
  | { readonly type: typeof PickerEventType.CaretMoved; readonly draft: string; readonly caret: number; readonly known?: readonly string[] }
  | { readonly type: typeof PickerEventType.ShortcutOpened; readonly caret: number }
  | { readonly type: typeof PickerEventType.Typed; readonly query: string }
  | { readonly type: typeof PickerEventType.Moved; readonly step: 1 | -1; readonly selectable: readonly boolean[] }
  | { readonly type: typeof PickerEventType.Escape }
  | { readonly type: typeof PickerEventType.BoxBlurred }
  | { readonly type: typeof PickerEventType.SearchBlurred }
  | { readonly type: typeof PickerEventType.Chosen };

export function settleIndex(index: number, selectable: readonly boolean[]): number {
  const count = selectable.length;
  for (let offset = 0; offset < count; offset += 1) {
    const at = (Math.max(0, index) + offset) % count;
    if (selectable[at] === true) {
      return at;
    }
  }
  return -1;
}

function moved(index: number, step: 1 | -1, selectable: readonly boolean[]): number {
  const count = selectable.length;
  for (let offset = 1; offset <= count; offset += 1) {
    const at = (((index + step * offset) % count) + count) % count;
    if (selectable[at] === true) {
      return at;
    }
  }
  return index;
}

const opened = (found: Detected): PickerState => ({ kind: PickerKind.Open, trigger: found.trigger, source: PickerSource.Typed, anchor: found.anchor, scope: found.scope, query: found.query, index: 0 });

function textChanged(state: PickerState, draft: string, caret: number, known?: readonly string[]): PickerState {
  const found = detectTrigger(draft, caret, known);
  switch (state.kind) {
    case PickerKind.Closed:
      return found === null ? state : opened(found);
    case PickerKind.Dismissed:
      return found !== null && found.trigger === state.trigger && found.anchor === state.anchor ? state : found === null ? CLOSED : opened(found);
    case PickerKind.Open:
      if (state.source === PickerSource.Shortcut) {
        return state;
      }
      return found === null ? CLOSED : found.trigger === state.trigger && found.anchor === state.anchor && found.scope === state.scope && found.query === state.query ? state : { ...state, trigger: found.trigger, anchor: found.anchor, scope: found.scope, query: found.query, index: 0 };
    default:
      return assertNever(state, "picker state");
  }
}

function caretMoved(state: PickerState, draft: string, caret: number, known?: readonly string[]): PickerState {
  if (state.kind === PickerKind.Closed || (state.kind === PickerKind.Open && state.source === PickerSource.Shortcut)) {
    return state;
  }
  const found = detectTrigger(draft, caret, known);
  const same = found !== null && found.trigger === state.trigger && found.anchor === state.anchor;
  return !same ? CLOSED : state.kind === PickerKind.Open ? textChanged(state, draft, caret, known) : state;
}

export function reducePicker(state: PickerState, event: PickerEvent): PickerState {
  switch (event.type) {
    case PickerEventType.TextChanged:
      return textChanged(state, event.draft, event.caret, event.known);
    case PickerEventType.CaretMoved:
      return caretMoved(state, event.draft, event.caret, event.known);
    case PickerEventType.ShortcutOpened:
      return state.kind === PickerKind.Open ? state : { kind: PickerKind.Open, trigger: PickerTrigger.Skills, source: PickerSource.Shortcut, anchor: event.caret, scope: MentionScope.Skills, query: "", index: 0 };
    case PickerEventType.Typed:
      return state.kind === PickerKind.Open ? { ...state, query: event.query, index: 0 } : state;
    case PickerEventType.Moved:
      return state.kind === PickerKind.Open && event.selectable.includes(true) ? { ...state, index: moved(settleIndex(state.index, event.selectable), event.step, event.selectable) } : state;
    case PickerEventType.Escape:
      if (state.kind !== PickerKind.Open) {
        return state;
      }
      return state.source === PickerSource.Typed ? { kind: PickerKind.Dismissed, trigger: state.trigger, anchor: state.anchor } : CLOSED;
    case PickerEventType.BoxBlurred:
      return state.kind === PickerKind.Open && state.source === PickerSource.Typed ? CLOSED : state;
    case PickerEventType.SearchBlurred:
      return state.kind === PickerKind.Open && state.source === PickerSource.Shortcut ? CLOSED : state;
    case PickerEventType.Chosen:
      return CLOSED;
    default:
      return assertNever(event, "picker event");
  }
}


export const PickerKey = { Next: "next", Previous: "previous", Choose: "choose", Insert: "insert", Close: "close", Hold: "hold", Pass: "pass" } as const;
export type PickerKey = (typeof PickerKey)[keyof typeof PickerKey];

export type KeyFacts = { readonly key: string; readonly shiftKey: boolean; readonly ctrlKey: boolean; readonly metaKey: boolean; readonly altKey: boolean; readonly composing: boolean };

export const PickerRows = { Row: "row", Loading: "loading", None: "none" } as const;
export type PickerRows = (typeof PickerRows)[keyof typeof PickerRows];

export type PickerRowsSource = { readonly from: "list"; readonly status: LoadState } | { readonly from: "search"; readonly view: SearchViewKind };

export function pickerRowsOf(hasRow: boolean, source: PickerRowsSource): PickerRows {
  if (hasRow) {
    return PickerRows.Row;
  }
  const loading = source.from === "search" ? source.view === SearchViewKind.Loading : source.status === LoadState.Loading || source.status === LoadState.Refreshing;
  return loading ? PickerRows.Loading : PickerRows.None;
}

export function pickerKeyOf(facts: KeyFacts, rows: PickerRows): PickerKey {
  if (facts.composing || facts.ctrlKey || facts.metaKey || facts.altKey) {
    return PickerKey.Pass;
  }
  switch (facts.key) {
    case "ArrowDown":
      return PickerKey.Next;
    case "ArrowUp":
      return PickerKey.Previous;
    case "Enter":
      return facts.shiftKey ? PickerKey.Pass : rows === PickerRows.Row ? PickerKey.Choose : rows === PickerRows.Loading ? PickerKey.Hold : PickerKey.Pass;
    case "Tab":
      return facts.shiftKey || rows !== PickerRows.Row ? PickerKey.Pass : PickerKey.Insert;
    case "Escape":
      return PickerKey.Close;
    default:
      return PickerKey.Pass;
  }
}

export const isSkillShortcut = (facts: KeyFacts): boolean => facts.key.toLowerCase() === "k" && facts.shiftKey && (facts.ctrlKey || facts.metaKey) && !facts.altKey && !facts.composing;


export const ChoiceKind = { Insert: "insert", Run: "run", Lead: "lead", Attachment: "attachment" } as const;
export type Choice =
  | { readonly kind: typeof ChoiceKind.Insert; readonly token: string }
  | { readonly kind: typeof ChoiceKind.Run; readonly text: string; readonly inline: boolean }
  | { readonly kind: typeof ChoiceKind.Lead; readonly name: string }
  | { readonly kind: typeof ChoiceKind.Attachment; readonly stagedIndex?: number; readonly receipt?: { readonly id: string; readonly sha256: string; readonly name: string; readonly mediaType: string; readonly bytes?: number } };

export type Pickable = {
  readonly name: string;
  readonly requiredArguments: number;
  readonly kind?: "command" | "prompt" | "skill" | "attachment" | "file" | "folder";
  readonly path?: string;
  readonly confirm?: boolean;
  readonly attachment?: { readonly stagedIndex?: number; readonly receipt?: { readonly id: string; readonly sha256: string; readonly name: string; readonly mediaType: string; readonly bytes?: number } };
};

export function choiceOf(
  trigger: PickerTrigger,
  row: Pickable,
  how: typeof PickerKey.Choose | typeof PickerKey.Insert,
  canRun: boolean,
  leading = true,
  wikilinks = false,
): Choice {
  if (row.kind === "skill" || trigger === PickerTrigger.Skills) {
    return { kind: ChoiceKind.Insert, token: wikilinks ? `${skillLinkToken(row.name)} ` : `$${row.name} ` };
  }
  if (row.kind === "prompt" || trigger === PickerTrigger.Prompts) {
    return { kind: ChoiceKind.Insert, token: wikilinks ? `${promptLinkToken(row.name)} ` : promptToken(row.name) };
  }
  if (row.kind === "attachment") {
    return {
      kind: ChoiceKind.Attachment,
      ...(row.attachment?.stagedIndex === undefined ? {} : { stagedIndex: row.attachment.stagedIndex }),
      ...(row.attachment?.receipt === undefined ? {} : { receipt: row.attachment.receipt }),
    };
  }
  if (row.kind === "file" || row.kind === "folder" || trigger === PickerTrigger.Mention) {
    const target = row.path ?? row.name;
    const token = wikilinks
      ? `${row.kind === "folder" ? folderLinkToken(target) : fileLinkToken(target)} `
      : mentionToken(target);
    return { kind: ChoiceKind.Insert, token };
  }
  switch (trigger) {
    case PickerTrigger.Commands: {
      const readyToRun = how === PickerKey.Choose && canRun && row.requiredArguments === 0;
      if (!leading) {
        return readyToRun ? { kind: ChoiceKind.Run, text: `/${row.name}`, inline: true } : { kind: ChoiceKind.Lead, name: row.name };
      }
      return readyToRun ? { kind: ChoiceKind.Run, text: `/${row.name}`, inline: false } : { kind: ChoiceKind.Insert, token: `/${row.name} ` };
    }
    default:
      return assertNever(trigger, "picker trigger");
  }
}

export function isFilePickerTrigger(trigger: PickerTrigger, scope: MentionScope): boolean {
  return trigger === PickerTrigger.Mention || isFileMentionScope(scope);
}

export function withoutToken(draft: string, anchor: number, caret: number): { readonly text: string; readonly caret: number } {
  const before = draft.slice(0, anchor);
  const after = draft.slice(caret);
  return { text: `${before}${/\s$/.test(before) ? after.replace(/^[ \t]/, "") : after}`, caret: anchor };
}

export function commandInDraft(draft: string, name: string): { readonly text: string; readonly caret: number } {
  const rest = draft.startsWith("/") ? draft.replace(/^\/\S*/, "") : draft === "" ? "" : ` ${draft}`;
  return { text: `/${name}${rest.startsWith(" ") ? rest : ` ${rest}`}`, caret: name.length + 2 };
}

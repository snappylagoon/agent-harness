import { assertNever } from "@agent-harness/client-sdk";

import { LoadState } from "../../client/LoadState";
import { SearchViewKind } from "./MentionSearchState";
import { AT, MentionScope, SLASH, mentionToken, parseMention } from "./MentionSyntax";

// The state machine of the composer's inline pickers (docs/specs/CHAT_COMPOSER_PLAN.md, 4.3), pure. Three things are known: which picker (the
// commands behind `/`, the skills behind `$` or Ctrl+Shift+K), where it came from (a trigger typed in the box, or the shortcut, which gives the
// picker a search box of its own) and the query and the highlighted row. Closed, Open and Dismissed (Esc was pressed for this very token: it
// stays shut until the token is gone, so typing on does not reopen it) are the only states, and every event has one answer in each.

export const PickerTrigger = { Commands: "commands", Skills: "skills", Mention: "mention" } as const;
export type PickerTrigger = (typeof PickerTrigger)[keyof typeof PickerTrigger];

/** Where the picker came from: `Typed` reads its query from the box, `Shortcut` from a search box of its own (and inserts at the caret). */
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
      /** Where the token starts in the draft (the caret, for the shortcut): what a choice replaces runs from here to the caret. */
      readonly anchor: number;
      /** Which kinds of row the typed prefix asks for (`/skill:` skills only, `@file:` files only). */
      readonly scope: MentionScope;
      readonly query: string;
      readonly index: number;
    }
  | { readonly kind: typeof PickerKind.Dismissed; readonly trigger: PickerTrigger; readonly anchor: number };

export const CLOSED: PickerState = { kind: PickerKind.Closed };

// ── what the box holds ───────────────────────────────────────────────────────────

/** A trigger found in the box at the caret: the token runs from `anchor` (its start) to `end` (the caret). */
export type Detected = { readonly trigger: PickerTrigger; readonly anchor: number; readonly end: number; readonly scope: MentionScope; readonly query: string };

const SKILL_WORD = /^\$([A-Za-z][\w:-]*)?$/;
/** A shell variable looks like `HOME` or `PATH_2`: all upper-case letters, digits and underscores. `$HOME` opens nothing; `$deploy` and `$Deploy-x` do. */
const SHELL_WORD = /^[A-Z0-9_]+$/;

/**
 * The one place that says which picker the text before the caret asks for, for both message boxes. A trigger starts only at the start of a word (the
 * start of the text, or after whitespace or a newline), so `https://x/skill:a`, `a/b:c`, `a@b` and `a$b` open nothing. The token runs from its start to
 * the caret (no whitespace in it), and the text after the caret does not matter. `/` opens the commands and the skills, at the start of the draft and
 * anywhere else in it (after a space or a newline). `$` followed by a letter opens the skills (`$5` does not). `@` opens the files and folders. A scope
 * prefix (`/skill:`, `@folder:`) narrows the list and is not part of the query. A `$` word that looks like a shell variable (`$HOME`) does not open.
 * A `/` in the middle of the draft (not at its start) opens only when the query is empty or starts a name in `known` (the command and skill names;
 * undefined while they are not loaded, then it opens so that they can load).
 */
export function detectTrigger(draft: string, caret: number, known?: readonly string[]): Detected | null {
  const end = Math.max(0, Math.min(caret, draft.length));
  const before = draft.slice(0, end);
  const wordStart = before.search(/\S*$/);
  const word = before.slice(wordStart);
  if (word.startsWith(SLASH)) {
    const found = { trigger: PickerTrigger.Commands, anchor: wordStart, end, ...parseMention(SLASH, word.slice(1)) };
    const wanted = found.query.toLowerCase();
    return wordStart > 0 && known !== undefined && wanted !== "" && !known.some((name) => name.toLowerCase().startsWith(wanted)) ? null : found;
  }
  if (word.startsWith(AT)) {
    return { trigger: PickerTrigger.Mention, anchor: wordStart, end, ...parseMention(AT, word.slice(1)) };
  }
  const skill = SKILL_WORD.exec(word);
  if (skill !== null && word.length >= 2 && !SHELL_WORD.test(word.slice(1))) {
    return { trigger: PickerTrigger.Skills, anchor: wordStart, end, scope: MentionScope.Skills, query: word.slice(1) };
  }
  return null;
}

/**
 * The draft after a choice: what ran from `anchor` to `caret` becomes `token`, and the caret goes right after it. The text after the caret stays. A token
 * that ends in a space does not add a second one when whitespace already follows the caret.
 */
export function insertToken(draft: string, anchor: number, caret: number, token: string): { readonly text: string; readonly caret: number } {
  const lead = anchor > 0 && !/\s/.test(draft[anchor - 1] ?? "") ? " " : "";
  const tail = draft.slice(caret);
  const text = /^\s/.test(tail) && token.endsWith(" ") ? token.slice(0, -1) : token;
  return { text: `${draft.slice(0, anchor)}${lead}${text}${tail}`, caret: anchor + lead.length + text.length };
}

// ── events ───────────────────────────────────────────────────────────────────────

export const PickerEventType = {
  /** The box changed: `draft` and the caret are what it holds now. */
  TextChanged: "textChanged",
  /** Only the caret moved (a click, an arrow): an open or dismissed token is left or kept; a closed picker does not open. */
  CaretMoved: "caretMoved",
  /** Ctrl+Shift+K: the skills, with a search box, inserting at the caret. */
  ShortcutOpened: "shortcutOpened",
  /** The search box of a shortcut picker changed. */
  Typed: "typed",
  /** An arrow: the next or previous row that can be chosen (`selectable` says which rows can). */
  Moved: "moved",
  Escape: "escape",
  /** The message box lost the focus (a click away). Only a picker typed in the box cares. */
  BoxBlurred: "boxBlurred",
  /** The search box lost the focus. Only a shortcut picker cares. */
  SearchBlurred: "searchBlurred",
  /** A row was chosen (Enter, Tab or a click): the picker is done. */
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

/** The row to highlight: `index` when it can be chosen, else the next that can (wrapping); -1 when none can. */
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
        // The shortcut's picker lives on its own search box; the text behind it is not its business.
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

/** The picker after an event. Every event has an answer in every state; the ones that mean nothing there return the state as it was. */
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
      // Esc on a typed token leaves the text and keeps the picker shut for that token; on the shortcut's it is simply closed.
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

// ── the key the box hands to the picker ──────────────────────────────────────────

/** What a key means to an open picker. `Pass` leaves it to the box (Enter then sends). `Hold` is consumed and does nothing: Enter while the list loads. */
export const PickerKey = { Next: "next", Previous: "previous", Choose: "choose", Insert: "insert", Close: "close", Hold: "hold", Pass: "pass" } as const;
export type PickerKey = (typeof PickerKey)[keyof typeof PickerKey];

export type KeyFacts = { readonly key: string; readonly shiftKey: boolean; readonly ctrlKey: boolean; readonly metaKey: boolean; readonly altKey: boolean; readonly composing: boolean };

/** What the open picker shows to Enter: a highlighted row, a list still loading, or a ready list without a row (empty, failed, nothing matches). */
export const PickerRows = { Row: "row", Loading: "loading", None: "none" } as const;
export type PickerRows = (typeof PickerRows)[keyof typeof PickerRows];

/** Where the rows come from: a loaded list (its load state) or the `@` search (its view). */
export type PickerRowsSource = { readonly from: "list"; readonly status: LoadState } | { readonly from: "search"; readonly view: SearchViewKind };

/** A row wins; else a list that is loading (or refreshing with no row) or a search that waits or runs is `Loading`; else `None`. */
export function pickerRowsOf(hasRow: boolean, source: PickerRowsSource): PickerRows {
  if (hasRow) {
    return PickerRows.Row;
  }
  const loading = source.from === "search" ? source.view === SearchViewKind.Loading : source.status === LoadState.Loading || source.status === LoadState.Refreshing;
  return loading ? PickerRows.Loading : PickerRows.None;
}

/**
 * Never during IME composition; a chord is not the picker's; arrows move, Esc closes. Enter picks the highlighted row and never sends; while the
 * list loads it is held (nothing is sent); with no row it passes and the box sends the text as typed. Tab inserts the row, else passes. Shift passes.
 */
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

/** Ctrl+Shift+K (or Cmd+Shift+K): the skills picker anywhere in the message. */
export const isSkillShortcut = (facts: KeyFacts): boolean => facts.key.toLowerCase() === "k" && facts.shiftKey && (facts.ctrlKey || facts.metaKey) && !facts.altKey && !facts.composing;

// ── what a choice does ───────────────────────────────────────────────────────────

/**
 * A choice puts text in the box (`Insert`), runs the command at once (`Run`; `inline` when the token was in the middle of the text: the token is then
 * removed and the rest of the draft stays) or, for a command that needs arguments chosen in the middle of the text, makes it the first word of the
 * draft (`Lead`: the token is removed and the rest of the draft becomes its arguments).
 */
export const ChoiceKind = { Insert: "insert", Run: "run", Lead: "lead" } as const;
export type Choice =
  | { readonly kind: typeof ChoiceKind.Insert; readonly token: string }
  | { readonly kind: typeof ChoiceKind.Run; readonly text: string; readonly inline: boolean }
  | { readonly kind: typeof ChoiceKind.Lead; readonly name: string };

/** A row as a choice sees it. `kind` is what the row is (a command, a skill, a file or a folder); without it the trigger decides. */
export type Pickable = { readonly name: string; readonly requiredArguments: number; readonly kind?: "command" | "skill" | "file" | "folder"; readonly path?: string };

/**
 * What choosing a row does. A skill is always inserted as `$name ` (also from `/`). A command with arguments to give is inserted as `/name ` (the
 * picker shuts and the person types them); one without is run, with Enter (`how` is `Choose`); Tab (`Insert`) always inserts. Without a session
 * (the landing) nothing can run, so a command is inserted. A file or folder is inserted as `@path ` (absolute; quoted when it has whitespace).
 * In the middle of the text (`leading` false) a command that needs nothing runs at once and its token is removed; one that needs arguments, or Tab,
 * makes it the first word of the draft (a command line runs only from the start).
 */
export function choiceOf(trigger: PickerTrigger, row: Pickable, how: typeof PickerKey.Choose | typeof PickerKey.Insert, canRun: boolean, leading = true): Choice {
  switch (trigger) {
    case PickerTrigger.Skills:
      return { kind: ChoiceKind.Insert, token: `$${row.name} ` };
    case PickerTrigger.Mention:
      return { kind: ChoiceKind.Insert, token: mentionToken(row.path ?? row.name) };
    case PickerTrigger.Commands:
      if (row.kind === "skill") {
        return { kind: ChoiceKind.Insert, token: `$${row.name} ` };
      }
      if (!leading) {
        return how === PickerKey.Choose && canRun && row.requiredArguments === 0 ? { kind: ChoiceKind.Run, text: `/${row.name}`, inline: true } : { kind: ChoiceKind.Lead, name: row.name };
      }
      return how === PickerKey.Choose && canRun && row.requiredArguments === 0 ? { kind: ChoiceKind.Run, text: `/${row.name}`, inline: false } : { kind: ChoiceKind.Insert, token: `/${row.name} ` };
    default:
      return assertNever(trigger, "picker trigger");
  }
}

/** The draft without the token that ran from `anchor` to `caret`; one of two spaces around it goes, and the caret stays where the token was. */
export function withoutToken(draft: string, anchor: number, caret: number): { readonly text: string; readonly caret: number } {
  const before = draft.slice(0, anchor);
  const after = draft.slice(caret);
  return { text: `${before}${/\s$/.test(before) ? after.replace(/^[ \t]/, "") : after}`, caret: anchor };
}

/** The draft with `/name ` as its command: a line that already starts with `/word` has that word replaced, the rest (the arguments) kept. */
export function commandInDraft(draft: string, name: string): { readonly text: string; readonly caret: number } {
  const rest = draft.startsWith("/") ? draft.replace(/^\/\S*/, "") : draft === "" ? "" : ` ${draft}`;
  return { text: `/${name}${rest.startsWith(" ") ? rest : ` ${rest}`}`, caret: name.length + 2 };
}

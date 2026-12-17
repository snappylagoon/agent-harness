// The reference tokens of the message box, pure (no CodeMirror): `$name` stands for a skill, `@path` (`@"a path with spaces"`) for a file or a folder.
// The text is the source of truth: a pill is only a view over a token. Offsets are UTF-16 code units (JavaScript string indexes), also on the wire.
//
// Token rule: it starts at a word start (the start of the text or after whitespace) and ends at whitespace or the end of the text. So `$20k`, `a$b`,
// `x@y.com` and `$review,` (the comma is part of the word, no skill has it) are plain text. Whether a token is a pill depends on the catalogue (`referenceState`).
//
// `$` takes only the shape of a skill name: a letter first, then letters, digits and `- _ . :`. It rejects shell-like words: `$1` and any digit-first word,
// `$$`, `${x}`, `$(x)` (no letter first), and the all-caps env names (`$HOME`, `$PATH`, `$MY_VAR`: capital letters, digits and `_` only). A lower-case or mixed-case word
// (`$review`, `$Review`) is a skill candidate.

import { ContextReferenceKind } from "@agent-harness/core/ContextReferenceKind";
import { KindIconName, PathKind, fileIconName } from "../kinds/KindIconNames";

/**
 * The kinds of reference a pill can stand for. The wire values are those of `ContextReferenceKind` in `@agent-harness/core` (snake_case).
 * A new kind is one more value and one more row in `REFERENCE_KINDS`.
 */
export const PillKind = { Skill: "skill", File: "file", Folder: "folder" } as const;
export type PillKind = (typeof PillKind)[keyof typeof PillKind];

export const DOLLAR = "$";
export const AT_SIGN = "@";
export type ReferenceSigil = typeof DOLLAR | typeof AT_SIGN;

export type KindRow = {
  readonly sigil: ReferenceSigil;
  /** The accessible prefix: the label of the pill reads `Skill: review`. */
  readonly prefix: string;
  /** The CSS variable that colours the icon. */
  readonly colorToken: string;
  /** The lucide icon of the pill for an id (a file by its extension, `features/kinds/KindIcons.ts`). */
  readonly icon: (id: string) => KindIconName;
  /** The text the pill shows for an id. */
  readonly label: (id: string) => string;
};

const baseName = (path: string): string => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? path;

export const REFERENCE_KINDS: Readonly<Record<PillKind, KindRow>> = {
  [PillKind.Skill]: { sigil: DOLLAR, prefix: "Skill", colorToken: "--primary", icon: () => KindIconName.Skill, label: (id) => id },
  [PillKind.File]: { sigil: AT_SIGN, prefix: "File", colorToken: "--muted-foreground", icon: (id) => fileIconName(id, PathKind.File), label: baseName },
  [PillKind.Folder]: { sigil: AT_SIGN, prefix: "Folder", colorToken: "--muted-foreground", icon: (id) => fileIconName(id, PathKind.Folder), label: (id) => `${baseName(id)}/` },
};

/** What a token is before the catalogue is asked: a skill name or a path (file or folder, the catalogue tells). */
export const Candidate = { Skill: "skill", Path: "path" } as const;
export type Candidate = (typeof Candidate)[keyof typeof Candidate];

export type ReferenceToken = { readonly sigil: ReferenceSigil; readonly candidate: Candidate; readonly id: string; readonly from: number; readonly to: number };

const SKILL_SHAPE = /^[A-Za-z][A-Za-z0-9._:-]*$/;
const SHELL_VARIABLE = /^[A-Z][A-Z0-9_]*$/;
const SPACE = /\s/;

/** The words of the text: runs without whitespace, except an `@"quoted path"` that is closed and followed by whitespace or the end. */
function* words(text: string): Generator<{ readonly from: number; readonly to: number }> {
  let index = 0;
  while (index < text.length) {
    if (SPACE.test(text[index]!)) {
      index++;
      continue;
    }
    const from = index;
    let to = from;
    if (text.startsWith(`${AT_SIGN}"`, from)) {
      const close = text.indexOf('"', from + 2);
      if (close >= 0 && (close + 1 === text.length || SPACE.test(text[close + 1]!))) to = close + 1;
    }
    if (to === from) {
      to = from;
      while (to < text.length && !SPACE.test(text[to]!)) to++;
    }
    yield { from, to };
    index = to;
  }
}

/** The token of one word, or null when the word is not a token shape. */
function tokenOf(word: string, from: number): ReferenceToken | null {
  const sigil = word[0];
  const to = from + word.length;
  if (sigil === DOLLAR) {
    const id = word.slice(1);
    return SKILL_SHAPE.test(id) && !SHELL_VARIABLE.test(id) ? { sigil, candidate: Candidate.Skill, id, from, to } : null;
  }
  if (sigil === AT_SIGN) {
    const quoted = word.length >= 3 && word[1] === '"' && word.endsWith('"');
    const id = quoted ? word.slice(2, -1) : word.slice(1);
    return id === "" || (!quoted && id.includes('"')) ? null : { sigil, candidate: Candidate.Path, id, from, to };
  }
  return null;
}

/** Every token shape of the text, in order, with UTF-16 offsets `[from, to)`. */
export function scanReferences(text: string): readonly ReferenceToken[] {
  const found: ReferenceToken[] = [];
  for (const { from, to } of words(text)) {
    const token = tokenOf(text.slice(from, to), from);
    if (token !== null) found.push(token);
  }
  return found;
}

/**
 * True when the word at the caret is an `@` token (also inside an `@"quoted path"`, closed or still being typed): then the `@` picker is the one that opens,
 * and a `/` in the path (`@src/app/x.ts`) does not open the slash picker. The step of the pickers calls it from `detectTrigger`.
 */
export function caretReferenceWins(text: string, caret: number): boolean {
  for (const { from, to } of words(text)) {
    if (caret >= from && caret <= to && text[from] === AT_SIGN) return true;
    if (from > caret) break;
  }
  // an unclosed quote still being typed: `@"my d|`
  const lineStart = text.lastIndexOf("\n", caret - 1) + 1;
  const open = text.slice(lineStart, caret).lastIndexOf(`${AT_SIGN}"`);
  if (open < 0) return false;
  const start = lineStart + open;
  return (start === 0 || SPACE.test(text[start - 1]!)) && !text.slice(start + 2, caret).includes('"');
}

/** What the catalogue knows: skill names, and paths (files and folders in context; `folders` marks which of them are folders). */
export type KnownReferences = { readonly skills: ReadonlySet<string>; readonly paths: ReadonlySet<string>; readonly folders: ReadonlySet<string> };

export const CatalogueStatus = { Loading: "loading", Failed: "failed", Ready: "ready" } as const;
export type CatalogueStatus = (typeof CatalogueStatus)[keyof typeof CatalogueStatus];

/**
 * The catalogue the editor validates against, by status. `failed` carries nothing: a token that was already drawn stays drawn (see `referenceState`'s
 * `previous`), the others are text, so a failed list never turns a pill into text and never makes a new one. `loading` behaves the same.
 */
export type ReferenceCatalogue =
  | { readonly status: typeof CatalogueStatus.Loading }
  | { readonly status: typeof CatalogueStatus.Failed }
  | ({ readonly status: typeof CatalogueStatus.Ready } & KnownReferences);

/** The kind a candidate has in the catalogue, or null when the catalogue does not know it. */
export function resolveKind(token: Pick<ReferenceToken, "candidate" | "id">, known: KnownReferences): PillKind | null {
  if (token.candidate === Candidate.Skill) return known.skills.has(token.id) ? PillKind.Skill : null;
  if (!known.paths.has(token.id)) return null;
  return known.folders.has(token.id) ? PillKind.Folder : PillKind.File;
}

/** The three states of a token (plan 4.2): plain text, a valid pill, a pill whose thing is gone (muted; send is still allowed, the host skips it). */
export const ReferenceState = { Text: "text", Pill: "pill", Unavailable: "unavailable" } as const;
export type ReferenceState = (typeof ReferenceState)[keyof typeof ReferenceState];

/**
 * The state of a token for a catalogue. `previous` is the state the token had on screen before (null for a token that was not drawn).
 * ready: a known token is a pill; a token that was drawn and is not known any more is unavailable; any other is text.
 * loading and failed: no validation; a drawn token keeps its state, any other is text.
 */
export function referenceState(token: Pick<ReferenceToken, "candidate" | "id">, catalogue: ReferenceCatalogue, previous: ReferenceState | null = null): ReferenceState {
  if (catalogue.status !== CatalogueStatus.Ready) return previous ?? ReferenceState.Text;
  if (resolveKind(token, catalogue) !== null) return ReferenceState.Pill;
  return previous === null || previous === ReferenceState.Text ? ReferenceState.Text : ReferenceState.Unavailable;
}

export type BuiltReference = { readonly kind: PillKind; readonly id: string; readonly label: string };

/** The valid references of the text, in order, once each by kind and id: the list a send step puts next to the text. */
export function buildReferences(text: string, known: KnownReferences): readonly BuiltReference[] {
  const seen = new Set<string>();
  const built: BuiltReference[] = [];
  for (const token of scanReferences(text)) {
    const kind = resolveKind(token, known);
    if (kind === null) continue;
    const key = `${kind}\0${token.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    built.push({ kind, id: token.id, label: REFERENCE_KINDS[kind].label(token.id) });
  }
  return built;
}

/** A reference as `turns.start` carries it (`references`): the wire kind, the id the token names, the label the person saw. */
export type SendReference = { readonly kind: ContextReferenceKind; readonly id: string; readonly label?: string };

/**
 * The references a send carries, built from the text through one function for both editors. It is the valid tokens of `buildReferences` (same order, same dedupe) plus the skills whose token
 * is still in the text and that are drawn as unavailable (`unavailableSkills`: the skill was known and is gone): they are sent too, the host records them
 * unresolved (warn, never block). Image tokens are not references here. An empty list means the caller omits the field.
 */
export function referencesForSend(text: string, known: KnownReferences, unavailableSkills: Iterable<string> = []): readonly SendReference[] {
  const gone = new Set(unavailableSkills);
  const seen = new Set<string>();
  const built: SendReference[] = [];
  for (const token of scanReferences(text)) {
    const kind = resolveKind(token, known) ?? (token.candidate === Candidate.Skill && gone.has(token.id) ? PillKind.Skill : null);
    if (kind === null) continue;
    const key = `${kind}\0${token.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    built.push({ kind, id: token.id, label: REFERENCE_KINDS[kind].label(token.id) });
  }
  return built;
}

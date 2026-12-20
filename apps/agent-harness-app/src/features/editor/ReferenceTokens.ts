
import { ContextReferenceKind } from "@agent-harness/core/ContextReferenceKind";
import { KindIconName, PathKind, fileIconName } from "../kinds/KindIconNames";

export const PillKind = { Skill: "skill", File: "file", Folder: "folder" } as const;
export type PillKind = (typeof PillKind)[keyof typeof PillKind];

export const DOLLAR = "$";
export const AT_SIGN = "@";
export type ReferenceSigil = typeof DOLLAR | typeof AT_SIGN;

export type KindRow = {
  readonly sigil: ReferenceSigil;
  readonly prefix: string;
  readonly colorToken: string;
  readonly icon: (id: string) => KindIconName;
  readonly label: (id: string) => string;
};

const baseName = (path: string): string => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? path;

export const REFERENCE_KINDS: Readonly<Record<PillKind, KindRow>> = {
  [PillKind.Skill]: { sigil: DOLLAR, prefix: "Skill", colorToken: "--primary", icon: () => KindIconName.Skill, label: (id) => id },
  [PillKind.File]: { sigil: AT_SIGN, prefix: "File", colorToken: "--muted-foreground", icon: (id) => fileIconName(id, PathKind.File), label: baseName },
  [PillKind.Folder]: { sigil: AT_SIGN, prefix: "Folder", colorToken: "--muted-foreground", icon: (id) => fileIconName(id, PathKind.Folder), label: (id) => `${baseName(id)}/` },
};

export const Candidate = { Skill: "skill", Path: "path" } as const;
export type Candidate = (typeof Candidate)[keyof typeof Candidate];

export type ReferenceToken = { readonly sigil: ReferenceSigil; readonly candidate: Candidate; readonly id: string; readonly from: number; readonly to: number };

const SKILL_SHAPE = /^[A-Za-z][A-Za-z0-9._:-]*$/;
const SHELL_VARIABLE = /^[A-Z][A-Z0-9_]*$/;
const SPACE = /\s/;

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

export function scanReferences(text: string): readonly ReferenceToken[] {
  const found: ReferenceToken[] = [];
  for (const { from, to } of words(text)) {
    const token = tokenOf(text.slice(from, to), from);
    if (token !== null) found.push(token);
  }
  return found;
}

export function caretReferenceWins(text: string, caret: number): boolean {
  for (const { from, to } of words(text)) {
    if (caret >= from && caret <= to && text[from] === AT_SIGN) return true;
    if (from > caret) break;
  }
  const lineStart = text.lastIndexOf("\n", caret - 1) + 1;
  const open = text.slice(lineStart, caret).lastIndexOf(`${AT_SIGN}"`);
  if (open < 0) return false;
  const start = lineStart + open;
  return (start === 0 || SPACE.test(text[start - 1]!)) && !text.slice(start + 2, caret).includes('"');
}

export type KnownReferences = { readonly skills: ReadonlySet<string>; readonly paths: ReadonlySet<string>; readonly folders: ReadonlySet<string> };

export const CatalogueStatus = { Loading: "loading", Failed: "failed", Ready: "ready" } as const;
export type CatalogueStatus = (typeof CatalogueStatus)[keyof typeof CatalogueStatus];

export type ReferenceCatalogue =
  | { readonly status: typeof CatalogueStatus.Loading }
  | { readonly status: typeof CatalogueStatus.Failed }
  | ({ readonly status: typeof CatalogueStatus.Ready } & KnownReferences);

export function resolveKind(token: Pick<ReferenceToken, "candidate" | "id">, known: KnownReferences): PillKind | null {
  if (token.candidate === Candidate.Skill) return known.skills.has(token.id) ? PillKind.Skill : null;
  if (!known.paths.has(token.id)) return null;
  return known.folders.has(token.id) ? PillKind.Folder : PillKind.File;
}

export const ReferenceState = { Text: "text", Pill: "pill", Unavailable: "unavailable" } as const;
export type ReferenceState = (typeof ReferenceState)[keyof typeof ReferenceState];

export function referenceState(token: Pick<ReferenceToken, "candidate" | "id">, catalogue: ReferenceCatalogue, previous: ReferenceState | null = null): ReferenceState {
  if (catalogue.status !== CatalogueStatus.Ready) return previous ?? ReferenceState.Text;
  if (resolveKind(token, catalogue) !== null) return ReferenceState.Pill;
  return previous === null || previous === ReferenceState.Text ? ReferenceState.Text : ReferenceState.Unavailable;
}

export type BuiltReference = { readonly kind: PillKind; readonly id: string; readonly label: string };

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

export type SendReference = { readonly kind: ContextReferenceKind; readonly id: string; readonly label?: string };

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

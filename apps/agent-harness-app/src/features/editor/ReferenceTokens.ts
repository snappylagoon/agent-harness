import { ContextReferenceKind } from "@agent-harness/core/ContextReferenceKind";
import { KindIconName, PathKind, fileIconName } from "../kinds/KindIconNames";
import { decodeLinkLabel, encodeLinkLabel, linkTokenPattern, isImageScheme } from "./AttachmentTokens";

export const PillKind = { Skill: "skill", Prompt: "prompt", File: "file", Folder: "folder", Issue: "issue" } as const;
export type PillKind = (typeof PillKind)[keyof typeof PillKind];

export const DOLLAR = "$";
export const BANG = "!";
export const AT_SIGN = "@";
export const LINK_OPEN = "[";
export type ReferenceSigil = typeof DOLLAR | typeof BANG | typeof AT_SIGN | typeof LINK_OPEN;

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
  [PillKind.Prompt]: { sigil: BANG, prefix: "Prompt", colorToken: "--primary", icon: () => KindIconName.Prompt, label: (id) => id },
  [PillKind.File]: { sigil: AT_SIGN, prefix: "File", colorToken: "--muted-foreground", icon: (id) => fileIconName(id, PathKind.File), label: baseName },
  [PillKind.Folder]: { sigil: AT_SIGN, prefix: "Folder", colorToken: "--muted-foreground", icon: (id) => fileIconName(id, PathKind.Folder), label: (id) => `${baseName(id)}/` },
  [PillKind.Issue]: { sigil: LINK_OPEN, prefix: "Issue", colorToken: "--primary", icon: () => KindIconName.Issue, label: (id) => id },
};

export function encodeReferenceTarget(target: string): string {
  return target
    .replace(/%/g, "%25")
    .replace(/\s/g, (ch) => encodeURIComponent(ch))
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29");
}

export function decodeReferenceTarget(encoded: string): string {
  if (!encoded.includes("%")) return encoded;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

export const skillLinkToken = (name: string): string => `[${encodeLinkLabel(name)}](skill:${encodeReferenceTarget(name)})`;
export const promptLinkToken = (name: string): string => `[${encodeLinkLabel(name)}](prompt:${encodeReferenceTarget(name)})`;
export const fileLinkToken = (path: string): string => `[${encodeLinkLabel(baseName(path))}](file:${encodeReferenceTarget(path)})`;
export const issueLinkToken = (key: string, label: string = key): string => `[${encodeLinkLabel(label)}](issue:${encodeReferenceTarget(key)})`;
export const folderLinkToken = (path: string): string => `[${encodeLinkLabel(`${baseName(path)}/`)}](folder:${encodeReferenceTarget(path)})`;

export const Candidate = { Skill: "skill", Prompt: "prompt", Path: "path", Issue: "issue" } as const;
export type Candidate = (typeof Candidate)[keyof typeof Candidate];

export type ReferenceToken = {
  readonly sigil: ReferenceSigil;
  readonly candidate: Candidate;
  readonly id: string;
  readonly from: number;
  readonly to: number;
  readonly explicitKind?: PillKind;
  readonly label?: string;
};

const SKILL_SHAPE = /^[A-Za-z][A-Za-z0-9._:-]*$/;
const SHELL_VARIABLE = /^[A-Z][A-Z0-9_]*$/;
const PROMPT_SHAPE = /^[a-z][a-z0-9_-]*(?::[a-z][a-z0-9_-]*)*$/;
const REFERENCE_WIKILINK = /\[((?:\\.|[^[\]\r\n])+)\]\((skill|prompt|file|folder|issue):([^\s()]+)\)/g;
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
  if (sigil === BANG) {
    const id = word.slice(1);
    return PROMPT_SHAPE.test(id) ? { sigil, candidate: Candidate.Prompt, id, from, to } : null;
  }
  if (sigil === AT_SIGN) {
    const quoted = word.length >= 3 && word[1] === '"' && word.endsWith('"');
    const id = quoted ? word.slice(2, -1) : word.slice(1);
    return id === "" || (!quoted && id.includes('"')) ? null : { sigil, candidate: Candidate.Path, id, from, to };
  }
  return null;
}

const candidateForKind = (kind: PillKind): Candidate =>
  kind === PillKind.Skill ? Candidate.Skill : kind === PillKind.Prompt ? Candidate.Prompt : kind === PillKind.Issue ? Candidate.Issue : Candidate.Path;

export function scanReferences(text: string): readonly ReferenceToken[] {
  const found: ReferenceToken[] = [];
  const linkSpans: { from: number; to: number }[] = [];
  for (const match of text.matchAll(new RegExp(REFERENCE_WIKILINK.source, "g"))) {
    const from = match.index ?? 0;
    const to = from + match[0].length;
    const label = decodeLinkLabel(match[1]!);
    const kind = match[2]! as PillKind;
    const id = decodeReferenceTarget(match[3]!);
    if (id === "") continue;
    linkSpans.push({ from, to });
    found.push({
      sigil: LINK_OPEN,
      candidate: candidateForKind(kind),
      id,
      from,
      to,
      explicitKind: kind,
      label,
    });
  }
  const overlapsLink = (from: number, to: number): boolean => linkSpans.some((span) => from < span.to && to > span.from);
  for (const { from, to } of words(text)) {
    if (overlapsLink(from, to)) continue;
    const token = tokenOf(text.slice(from, to), from);
    if (token !== null) found.push(token);
  }
  found.sort((a, b) => a.from - b.from);
  return found;
}

export function caretReferenceWins(text: string, caret: number): boolean {
  for (const match of text.matchAll(new RegExp(REFERENCE_WIKILINK.source, "g"))) {
    const from = match.index ?? 0;
    const to = from + match[0].length;
    if (caret > from && caret <= to) return true;
  }
  for (const match of text.matchAll(linkTokenPattern())) {
    const from = match.index ?? 0;
    const to = from + match[0].length;
    if (caret > from && caret <= to) return true;
  }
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

export type KnownReferences = {
  readonly skills: ReadonlySet<string>;
  readonly prompts?: ReadonlySet<string>;
  readonly paths: ReadonlySet<string>;
  readonly folders: ReadonlySet<string>;
};

export const CatalogueStatus = { Loading: "loading", Failed: "failed", Ready: "ready" } as const;
export type CatalogueStatus = (typeof CatalogueStatus)[keyof typeof CatalogueStatus];

export type ReferenceCatalogue =
  | { readonly status: typeof CatalogueStatus.Loading }
  | { readonly status: typeof CatalogueStatus.Failed }
  | ({ readonly status: typeof CatalogueStatus.Ready } & KnownReferences);

export function resolveKind(token: Pick<ReferenceToken, "candidate" | "id" | "explicitKind">, known: KnownReferences): PillKind | null {
  if (token.explicitKind === PillKind.File || token.explicitKind === PillKind.Folder || token.explicitKind === PillKind.Issue) {
    return token.explicitKind;
  }
  if (token.candidate === Candidate.Skill) return known.skills.has(token.id) ? PillKind.Skill : null;
  if (token.candidate === Candidate.Prompt) return known.prompts?.has(token.id) === true ? PillKind.Prompt : null;
  if (!known.paths.has(token.id)) return null;
  return known.folders.has(token.id) ? PillKind.Folder : PillKind.File;
}

export const ReferenceState = { Text: "text", Pill: "pill", Unavailable: "unavailable" } as const;
export type ReferenceState = (typeof ReferenceState)[keyof typeof ReferenceState];

export function referenceState(
  token: Pick<ReferenceToken, "candidate" | "id" | "explicitKind">,
  catalogue: ReferenceCatalogue,
  previous: ReferenceState | null = null,
): ReferenceState {
  if (token.explicitKind === PillKind.File || token.explicitKind === PillKind.Folder || token.explicitKind === PillKind.Issue) {
    return ReferenceState.Pill;
  }
  if (catalogue.status !== CatalogueStatus.Ready) {
    return previous ?? (token.explicitKind !== undefined ? ReferenceState.Pill : ReferenceState.Text);
  }
  if (resolveKind(token, catalogue) !== null) return ReferenceState.Pill;
  if (token.explicitKind !== undefined) return ReferenceState.Unavailable;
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
    built.push({ kind, id: token.id, label: token.label ?? REFERENCE_KINDS[kind].label(token.id) });
  }
  return built;
}

export type SendReference = { readonly kind: ContextReferenceKind; readonly id: string; readonly label?: string };

export function referencesForSend(
  text: string,
  known: KnownReferences,
  unavailableSkills: Iterable<string> = [],
  unavailablePrompts: Iterable<string> = [],
): readonly SendReference[] {
  const goneSkills = new Set(unavailableSkills);
  const gonePrompts = new Set(unavailablePrompts);
  const seen = new Set<string>();
  const built: SendReference[] = [];
  for (const token of scanReferences(text)) {
    const kind =
      resolveKind(token, known) ??
      token.explicitKind ??
      (token.candidate === Candidate.Skill && goneSkills.has(token.id)
        ? PillKind.Skill
        : token.candidate === Candidate.Prompt && gonePrompts.has(token.id)
          ? PillKind.Prompt
          : null);
    if (kind === null) continue;
    const key = `${kind}\0${token.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    built.push({ kind, id: token.id, label: token.label ?? REFERENCE_KINDS[kind].label(token.id) });
  }
  for (const match of text.matchAll(linkTokenPattern())) {
    const label = decodeLinkLabel(match[1]!);
    const scheme = match[2]!;
    const id = match[3]!;
    const kind = isImageScheme(scheme) ? ContextReferenceKind.Image : ContextReferenceKind.Attachment;
    const key = `${kind}\0${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    built.push({ kind, id, label });
  }
  return built;
}

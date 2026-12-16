// The words of the composer's mentions, pure: what follows `/` or `@` (a scope prefix such as `skill:`) and how a path is written into the draft.
// One table says which prefix narrows which list; the prefix never reaches the query.

export const SLASH = "/";
export const AT = "@";
export type Sigil = typeof SLASH | typeof AT;

/** Which kinds of row a typed word lists. */
export const MentionScope = { All: "all", Skills: "skills", Commands: "commands", Files: "files", Folders: "folders" } as const;
export type MentionScope = (typeof MentionScope)[keyof typeof MentionScope];

/** The prefixes (lower case, with the colon) after each sigil and the scope each one narrows to. */
export const SCOPE_PREFIXES: Readonly<Record<Sigil, Readonly<Record<string, MentionScope>>>> = {
  [SLASH]: { "skill:": MentionScope.Skills, "skills:": MentionScope.Skills, "cmd:": MentionScope.Commands, "command:": MentionScope.Commands, "commands:": MentionScope.Commands },
  [AT]: { "file:": MentionScope.Files, "folder:": MentionScope.Folders },
};

/** The scope and the query of what follows the sigil. A known prefix (any case) is stripped; an unknown one is part of an ordinary query. */
export function parseMention(sigil: Sigil, word: string): { readonly scope: MentionScope; readonly query: string } {
  const lower = word.toLowerCase();
  for (const [prefix, scope] of Object.entries(SCOPE_PREFIXES[sigil])) {
    if (lower.startsWith(prefix)) {
      return { scope, query: word.slice(prefix.length) };
    }
  }
  return { scope: MentionScope.All, query: word };
}

/** A path as written after `@`: quoted with double quotes when it holds whitespace. */
export const quotePath = (path: string): string => (/\s/.test(path) ? `"${path}"` : path);

/** What a chosen file or folder inserts: `@path ` (`@"C:/a b/c.ts" ` when the path has whitespace). */
export const mentionToken = (path: string): string => `${AT}${quotePath(path)} `;

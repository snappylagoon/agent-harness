
export const SLASH = "/";
export const AT = "@";
export type Sigil = typeof SLASH | typeof AT;

export const MentionScope = { All: "all", Skills: "skills", Commands: "commands", Files: "files", Folders: "folders" } as const;
export type MentionScope = (typeof MentionScope)[keyof typeof MentionScope];

export const SCOPE_PREFIXES: Readonly<Record<Sigil, Readonly<Record<string, MentionScope>>>> = {
  [SLASH]: { "skill:": MentionScope.Skills, "skills:": MentionScope.Skills, "cmd:": MentionScope.Commands, "command:": MentionScope.Commands, "commands:": MentionScope.Commands },
  [AT]: { "file:": MentionScope.Files, "folder:": MentionScope.Folders },
};

export function parseMention(sigil: Sigil, word: string): { readonly scope: MentionScope; readonly query: string } {
  const lower = word.toLowerCase();
  for (const [prefix, scope] of Object.entries(SCOPE_PREFIXES[sigil])) {
    if (lower.startsWith(prefix)) {
      return { scope, query: word.slice(prefix.length) };
    }
  }
  return { scope: MentionScope.All, query: word };
}

export const quotePath = (path: string): string => (/\s/.test(path) ? `"${path}"` : path);

export const mentionToken = (path: string): string => `${AT}${quotePath(path)} `;

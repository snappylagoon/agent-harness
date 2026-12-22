export const SLASH = "/";
export const AT = "@";
export const BANG = "!";
export type Sigil = typeof SLASH | typeof AT;

export const MentionScope = {
  All: "all",
  Skills: "skills",
  Prompts: "prompts",
  Commands: "commands",
  FilesAll: "files_all",
  Files: "files",
  Folders: "folders",
} as const;
export type MentionScope = (typeof MentionScope)[keyof typeof MentionScope];

export const SCOPE_PREFIXES: Readonly<Record<Sigil, Readonly<Record<string, MentionScope>>>> = {
  [SLASH]: {
    "s:": MentionScope.Skills,
    "skill:": MentionScope.Skills,
    "skills:": MentionScope.Skills,
    "p:": MentionScope.Prompts,
    "prompt:": MentionScope.Prompts,
    "prompts:": MentionScope.Prompts,
    "c:": MentionScope.Commands,
    "cmd:": MentionScope.Commands,
    "command:": MentionScope.Commands,
    "commands:": MentionScope.Commands,
    "f:": MentionScope.FilesAll,
    "file:": MentionScope.Files,
    "files:": MentionScope.Files,
    "folder:": MentionScope.Folders,
    "folders:": MentionScope.Folders,
  },
  [AT]: {
    "file:": MentionScope.Files,
    "files:": MentionScope.Files,
    "folder:": MentionScope.Folders,
    "folders:": MentionScope.Folders,
  },
};

export function isFileMentionScope(scope: MentionScope): boolean {
  return scope === MentionScope.FilesAll || scope === MentionScope.Files || scope === MentionScope.Folders;
}

export function parseMention(sigil: Sigil, word: string): { readonly scope: MentionScope; readonly query: string } {
  const lower = word.toLowerCase();
  for (const [prefix, scope] of Object.entries(SCOPE_PREFIXES[sigil])) {
    if (lower.startsWith(prefix)) {
      return { scope, query: word.slice(prefix.length) };
    }
  }
  return { scope: sigil === AT ? MentionScope.FilesAll : MentionScope.All, query: word };
}

export const quotePath = (path: string): string => (/\s/.test(path) ? `"${path}"` : path);

export const mentionToken = (path: string): string => `${AT}${quotePath(path)} `;
export const promptToken = (name: string): string => `${BANG}${name} `;

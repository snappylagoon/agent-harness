// The names of the kind icons and the pure choice of a file icon by extension. No React and no lucide here: the pills of the editor and the reference tokens use it.
// The components are in `KindIcons.ts`.

/** The lucide name of each icon a kind can have; `KindShapes.ts` has the same keys. */
export const KindIconName = {
  Skill: "graduation-cap",
  Command: "square-terminal",
  File: "file",
  Text: "file-text",
  Code: "file-code",
  Json: "file-json",
  Image: "file-image",
  Spreadsheet: "file-spreadsheet",
  Archive: "file-archive",
  Audio: "file-audio",
  Video: "file-video",
  Shell: "file-terminal",
  Lock: "file-lock",
  Folder: "folder",
  FolderOpen: "folder-open",
} as const;
export type KindIconName = (typeof KindIconName)[keyof typeof KindIconName];

export const PathKind = { File: "file", Folder: "folder" } as const;
export type PathKind = (typeof PathKind)[keyof typeof PathKind];

const EXTENSIONS: Readonly<Record<string, KindIconName>> = Object.fromEntries(
  (
    [
      [KindIconName.Text, "txt md mdx log rst"],
      [KindIconName.Code, "ts tsx js jsx mjs cjs py rb go rs java kt c h cpp hpp cs php swift sql html css scss vue svelte yml yaml toml xml"],
      [KindIconName.Json, "json jsonc json5"],
      [KindIconName.Image, "png jpg jpeg gif webp svg bmp ico avif"],
      [KindIconName.Spreadsheet, "csv tsv xls xlsx ods"],
      [KindIconName.Archive, "zip tar gz tgz bz2 xz 7z rar"],
      [KindIconName.Audio, "mp3 wav ogg flac m4a"],
      [KindIconName.Video, "mp4 mov webm mkv avi"],
      [KindIconName.Shell, "sh bash zsh fish ps1 bat cmd"],
      [KindIconName.Lock, "lock lockb"],
    ] as const
  ).flatMap(([icon, list]) => list.split(" ").map((extension) => [extension, icon] as const)),
);

const baseName = (path: string): string => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? path;

/** The icon name of a path: a folder is `folder` (`folder-open` when open); a file by its extension, `file` when the extension is unknown or there is none (a dotfile has none). `.env` files and lock files get the lock. */
export function fileIconName(path: string, kind: PathKind, open = false): KindIconName {
  if (kind === PathKind.Folder) return open ? KindIconName.FolderOpen : KindIconName.Folder;
  const name = baseName(path).toLowerCase();
  if (name === ".env" || name.startsWith(".env.")) return KindIconName.Lock;
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? KindIconName.File : (EXTENSIONS[name.slice(dot + 1)] ?? KindIconName.File);
}

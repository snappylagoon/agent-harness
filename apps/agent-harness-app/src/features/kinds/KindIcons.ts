import { FileArchiveIcon, FileAudioIcon, FileCodeIcon, FileIcon, FileImageIcon, FileJsonIcon, FileLockIcon, FileSpreadsheetIcon, FileTerminalIcon, FileTextIcon, FileVideoIcon, FolderIcon, FolderOpenIcon, GraduationCapIcon, SquareTerminalIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { KindIconName, fileIconName } from "./KindIconNames";
import type { PathKind } from "./KindIconNames";

export { KindIconName, PathKind, fileIconName } from "./KindIconNames";

// The one home of the icon of each kind of thing the app names: a skill, a slash command, a file and a folder (docs/APP.md, "Kind icons").
// A place that shows one of them imports it from here; it does not pick a lucide icon itself.
// `square-terminal` is also the icon of the Terminal tab (`features/layout/TabIcons.ts`): a command and a terminal share the glyph on purpose.

export const SkillIcon: LucideIcon = GraduationCapIcon;
export const CommandIcon: LucideIcon = SquareTerminalIcon;

export const KIND_ICONS: Readonly<Record<KindIconName, LucideIcon>> = {
  [KindIconName.Skill]: SkillIcon,
  [KindIconName.Command]: CommandIcon,
  [KindIconName.File]: FileIcon,
  [KindIconName.Text]: FileTextIcon,
  [KindIconName.Code]: FileCodeIcon,
  [KindIconName.Json]: FileJsonIcon,
  [KindIconName.Image]: FileImageIcon,
  [KindIconName.Spreadsheet]: FileSpreadsheetIcon,
  [KindIconName.Archive]: FileArchiveIcon,
  [KindIconName.Audio]: FileAudioIcon,
  [KindIconName.Video]: FileVideoIcon,
  [KindIconName.Shell]: FileTerminalIcon,
  [KindIconName.Lock]: FileLockIcon,
  [KindIconName.Folder]: FolderIcon,
  [KindIconName.FolderOpen]: FolderOpenIcon,
};

/** The lucide icon of a file or folder row, pill or chip (`path` may be a bare name). */
export const fileIconFor = (path: string, kind: PathKind, open = false): LucideIcon => KIND_ICONS[fileIconName(path, kind, open)];

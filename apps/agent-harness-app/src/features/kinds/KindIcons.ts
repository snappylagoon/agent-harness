import { BotIcon, CircleAlertIcon, CircleDotIcon, EyeIcon, FileArchiveIcon, FileAudioIcon, FileCodeIcon, FileIcon, FileImageIcon, FileJsonIcon, FileLockIcon, FileSpreadsheetIcon, FileTerminalIcon, FileTextIcon, FileVideoIcon, FolderIcon, FolderOpenIcon, GlobeIcon, GraduationCapIcon, HammerIcon, ListTodoIcon, MessageCircleIcon, MessageCircleQuestionMarkIcon, SearchIcon, SparklesIcon, SquarePenIcon, SquareTerminalIcon, WrenchIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { ToolIconKind } from "../chat/ToolIcons";
import { KindIconName, fileIconName } from "./KindIconNames";
import type { PathKind } from "./KindIconNames";

export { KindIconName, PathKind, fileIconName } from "./KindIconNames";


export const SkillIcon: LucideIcon = GraduationCapIcon;
export const PromptIcon: LucideIcon = SparklesIcon;
export const CommandIcon: LucideIcon = SquareTerminalIcon;

export const KIND_ICONS: Readonly<Record<KindIconName, LucideIcon>> = {
  [KindIconName.Skill]: SkillIcon,
  [KindIconName.Prompt]: PromptIcon,
  [KindIconName.Command]: CommandIcon,
  [KindIconName.Issue]: CircleDotIcon,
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

export const fileIconFor = (path: string, kind: PathKind, open = false): LucideIcon => KIND_ICONS[fileIconName(path, kind, open)];

export const TOOL_ICONS: Readonly<Record<ToolIconKind, LucideIcon>> = {
  [ToolIconKind.Shell]: CommandIcon,
  [ToolIconKind.Read]: EyeIcon,
  [ToolIconKind.Edit]: SquarePenIcon,
  [ToolIconKind.Search]: SearchIcon,
  [ToolIconKind.Web]: GlobeIcon,
  [ToolIconKind.Agent]: BotIcon,
  [ToolIconKind.Ask]: MessageCircleQuestionMarkIcon,
  [ToolIconKind.Todo]: ListTodoIcon,
  [ToolIconKind.Other]: WrenchIcon,
  [ToolIconKind.Alert]: CircleAlertIcon,
  [ToolIconKind.Warning]: CircleAlertIcon,
  [ToolIconKind.Mixed]: HammerIcon,
};

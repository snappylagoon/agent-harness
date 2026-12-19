import { FadeText } from "@/components/ui/fade-text";
import { assertNever } from "@agent-harness/client-sdk";
import type { LucideIcon } from "lucide-react";

import { Tip } from "../sidebar/Tip";
import { Badge } from "@/components/ui/badge";
import { FileKindIcon } from "../kinds/FileKindIcon";
import { CommandIcon, PathKind, SkillIcon } from "../kinds/KindIcons";
import { KIND_LABEL, RowKind } from "./PickerEntries";
import type { PickerRow } from "./PickerEntries";

// One row of a picker or of a "+" menu list: the name (`/name` or `$name`) with the argument hint, the description, and the badges: asks first,
// untrusted (a command of the working folder), where it came from, and what kind it is. A row that cannot be chosen also says why, for a screen reader.
// A file or folder of `@` is an icon, the name and the folder it is in, without badges.

export function RowView({ row }: { row: PickerRow }) {
  switch (row.kind) {
    case RowKind.Command:
      return <NameRow row={row} prefix="/" Icon={CommandIcon} />;
    case RowKind.Skill:
      return <NameRow row={row} prefix="$" Icon={SkillIcon} />;
    case RowKind.File:
    case RowKind.Folder:
      return <PathRow row={row} />;
    default:
      return assertNever(row.kind, "row kind");
  }
}

function PathRow({ row }: { row: PickerRow }) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <FileKindIcon path={row.name} kind={row.kind === RowKind.Folder ? PathKind.Folder : PathKind.File} aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <FadeText className="text-sm font-medium">{row.name}</FadeText>
      {row.description === "" ? null : <FadeText className="min-w-0 flex-1 text-xs text-muted-foreground">{row.description}</FadeText>}
    </span>
  );
}

function NameRow({ row, prefix, Icon }: { row: PickerRow; prefix: string; Icon: LucideIcon }) {
  return (
    <>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <Icon aria-hidden className="size-4 shrink-0 self-center text-muted-foreground" />
          <Tip label={`${prefix}${row.name}`}><FadeText data-slot="picker-item-label" className="min-w-0 flex-1 font-mono text-sm font-medium">{`${prefix}${row.name}`}</FadeText></Tip>
          {row.hint === "" ? null : <FadeText className="min-w-0 max-w-[35%] font-mono text-xs text-muted-foreground">{row.hint}</FadeText>}
        </span>
        {row.description === "" ? null : <FadeText className="text-xs text-muted-foreground">{row.description}</FadeText>}
        {row.reason === null ? null : <span className="sr-only">{`Unavailable: ${row.reason}`}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {row.scope === undefined ? null : <Badge variant="outline" data-slot="script-scope">{row.scope}</Badge>}
        {row.confirm ? <Badge variant="outline">asks first</Badge> : null}
        {row.origin === "workspace" ? (
          <Badge variant="destructive" title="From the working folder: its text is not trusted">
            untrusted
          </Badge>
        ) : row.origin === "builtin" || row.origin === "" ? null : (
          <Badge variant="outline">{row.origin}</Badge>
        )}
        {row.badge === "" ? null : <Badge variant="secondary">{KIND_LABEL[row.badge]}</Badge>}
      </div>
    </>
  );
}

import { Badge } from "@/components/ui/badge";
import { KIND_LABEL, RowKind } from "./PickerEntries";
import type { PickerRow } from "./PickerEntries";

// One row of a picker or of a "+" menu list: the name (`/name` or `$name`) with the argument hint, the description, and the badges: asks first,
// untrusted (a command of the working folder), where it came from, and what kind it is. A row that cannot be chosen also says why, for a screen reader.

export function RowView({ row }: { row: PickerRow }) {
  const prefix = row.kind === RowKind.Command ? "/" : "$";
  return (
    <>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 font-mono text-sm font-medium">{`${prefix}${row.name}`}</span>
          {row.hint === "" ? null : <span className="truncate font-mono text-xs text-muted-foreground">{row.hint}</span>}
        </span>
        {row.description === "" ? null : <span className="truncate text-xs text-muted-foreground">{row.description}</span>}
        {row.reason === null ? null : <span className="sr-only">{`Unavailable: ${row.reason}`}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-1">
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

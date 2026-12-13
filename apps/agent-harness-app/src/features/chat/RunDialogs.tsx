import { useMemo, useState } from "react";

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useCommandList } from "./Menus";
import { KIND_LABEL, ORIGIN_LABEL, commandRow, filterRows, groupByOrigin, usageOf } from "./PickerEntries";
import { findCommand } from "./RunCommand";
import type { CommandLine } from "./RunCommand";

// The two dialogs a command can raise (a lazy chunk): the confirmation of a command that asks first, and the list of commands (`/help`).

/** "Run /delete?": what the command does and the arguments it will run with; Run answers yes, Cancel (or Esc) no. */
export function RunConfirm({ sessionId, line, onAnswer }: { sessionId: string | null; line: CommandLine; onAnswer: (confirmed: boolean) => void }) {
  const commands = useCommandList(sessionId, true);
  const command = findCommand(commands.data ?? [], line.name);
  return (
    <AlertDialog open onOpenChange={(open) => (open ? undefined : onAnswer(false))}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{`Run /${line.name}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {command === null ? "This command asks before it runs." : command.description}
            {line.arguments === "" ? "" : ` Arguments: ${line.arguments}`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => onAnswer(true)}>
            Run
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Every command, grouped by where it came from, with a search box; `search` is what `/help <name>` asked for. */
export function HelpDialog({ sessionId, search, onClose }: { sessionId: string | null; search: string; onClose: () => void }) {
  const commands = useCommandList(sessionId, true);
  const [query, setQuery] = useState(search);
  const groups = useMemo(() => groupByOrigin(filterRows((commands.data ?? []).map(commandRow), query)), [commands.data, query]);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[85vh] overflow-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Commands</DialogTitle>
          <DialogDescription>Type / at the start of a message to pick one. A command marked "asks first" confirms before it runs; one from the working folder is not trusted.</DialogDescription>
        </DialogHeader>
        <Input type="search" aria-label="Search commands" placeholder="Search commands" value={query} onChange={(event) => setQuery(event.target.value)} autoFocus />
        <div className="-mr-2 flex max-h-[55vh] flex-col gap-4 overflow-y-auto pr-2">
          {commands.isPending ? (
            <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner className="size-4" />
              Loading commands
            </div>
          ) : null}
          {commands.isError ? <p role="alert" className="text-sm text-destructive">The commands could not be loaded.</p> : null}
          {commands.isSuccess && groups.length === 0 ? <p className="text-sm text-muted-foreground">No command matches.</p> : null}
          {groups.map((group) => (
            <section key={group.origin} aria-label={ORIGIN_LABEL[group.origin]} className="flex flex-col gap-1">
              <h3 className="text-xs font-medium text-muted-foreground">{ORIGIN_LABEL[group.origin]}</h3>
              <ul className="flex flex-col">
                {group.rows.map((row) => (
                  <li key={row.id} data-command={row.name} title={row.reason ?? undefined} className={`flex items-start gap-2 rounded-md px-2 py-1.5 text-sm ${row.selectable ? "" : "opacity-50"}`}>
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="font-mono">{usageOf(row)}</span>
                      <span className="text-xs text-muted-foreground">{row.description}</span>
                      {row.reason === null ? null : <span className="text-xs text-muted-foreground">{row.reason}</span>}
                    </div>
                    {row.confirm ? <Badge variant="outline">asks first</Badge> : null}
                    {row.badge === "" ? null : <Badge variant="secondary">{KIND_LABEL[row.badge]}</Badge>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

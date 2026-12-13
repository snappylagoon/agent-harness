import { useQuery } from "@tanstack/react-query";
import { listAllSessions } from "../sessions/ListAll";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { formatTime, formatTokens, formatUsd } from "../../lib/Format";
import { operationLabel } from "../operations/Catalogue";
import type { CatalogueAspect } from "../operations/Catalogue";
import { useSessionOperationRuns } from "../operations/Hooks";

// The run history of one aspect: a panel over the page with the runs of one session (the newest first, a page at a time): the operation, how it ended, what
// started it, the executor attempts, the tokens and the cost. The settings page belongs to a session type, so the panel asks which session to read.

/** The runs of `aspect` in the session `sessionId`. */
export function OperationRunsTable({ sessionId, aspect }: { sessionId: string; aspect: string }) {
  const runs = useSessionOperationRuns(sessionId, { aspect });
  const items = runs.data?.pages.flatMap((page) => page.items) ?? [];
  if (runs.isError) {
    return <ProblemAlert message={messageOf(runs.error)} />;
  }
  if (runs.isPending) {
    return <Spinner className="size-4" />;
  }
  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">No run of this aspect in this session yet.</p>;
  }
  return (
    <div className="flex flex-col gap-3">
      <Table aria-label="Operation runs">
        <TableHeader>
          <TableRow>
            <TableHead>Operation</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Trigger</TableHead>
            <TableHead className="text-right">Attempts</TableHead>
            <TableHead className="text-right">Tokens</TableHead>
            <TableHead className="text-right">Cost</TableHead>
            <TableHead>Started</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((run) => (
            <TableRow key={run.id} data-slot="operation-run" data-status={run.status}>
              <TableCell>{operationLabel(run)}</TableCell>
              <TableCell>
                <Badge variant={run.status === "failed" ? "destructive" : run.status === "ok" ? "secondary" : "outline"}>{run.status}</Badge>
              </TableCell>
              <TableCell>{run.trigger}</TableCell>
              <TableCell className="text-right">{run.attemptCount}</TableCell>
              <TableCell className="text-right">{formatTokens(run.usage.totalTokens)}</TableCell>
              <TableCell className="text-right">{formatUsd(run.costUsd)}</TableCell>
              <TableCell>{formatTime(run.startedAt)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {runs.hasNextPage ? (
        <div>
          <Button type="button" size="sm" variant="outline" disabled={runs.isFetchingNextPage} onClick={() => void runs.fetchNextPage()}>
            Load more
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function OperationRunsPanel({ aspect, open, onClose }: { aspect: CatalogueAspect; open: boolean; onClose: () => void }) {
  const client = useClient();
  const sessions = useQuery({ queryKey: keys.sessions.list(), queryFn: () => listAllSessions(client, {}), enabled: open });
  const [picked, setPicked] = useState<string | null>(null);
  const items = sessions.data ?? [];
  const sessionId = picked ?? items[0]?.id ?? null;
  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <SheetContent side="right" className="w-full overflow-auto sm:max-w-3xl">
        <SheetHeader>
          <SheetTitle>{aspect.title} runs</SheetTitle>
          <SheetDescription>What the {aspect.title.toLowerCase()} operations ran in one session, newest first.</SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-4 px-4 pb-4">
          {sessions.isError ? <ProblemAlert message={messageOf(sessions.error)} /> : null}
          {sessions.isPending ? <Spinner className="size-4" /> : null}
          {sessions.isSuccess && items.length === 0 ? <p className="text-sm text-muted-foreground">There is no session yet.</p> : null}
          {items.length === 0 ? null : (
            <>
              <Select items={Object.fromEntries(items.map((one) => [one.id, one.title ?? one.id]))} value={sessionId ?? ""} onValueChange={(next) => setPicked(next as string)}>
                <SelectTrigger aria-label="Session" className="w-72 max-w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {items.map((one) => (
                    <SelectItem key={one.id} value={one.id}>{one.title ?? one.id}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {sessionId === null ? null : <OperationRunsTable key={sessionId} sessionId={sessionId} aspect={aspect.id} />}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

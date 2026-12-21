import { useQuery } from "@tanstack/react-query";
import { listAllSessions } from "../sessions/ListAll";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SettingsStatus, SettingsTable } from "@/features/settings/SettingsTable";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { formatTime, formatTokens, formatUsd } from "../../lib/Format";
import { operationLabel } from "../operations/Catalogue";
import type { CatalogueAspect } from "../operations/Catalogue";
import { useSessionOperationRuns } from "../operations/Hooks";
import { DetailDialog } from "../inspect/DetailDialog";
import { useDetail } from "../inspect/useDetail";
import { LOCKED_HEADER } from "./ScrollPages";


type Run = ReturnType<typeof useSessionOperationRuns>["data"] extends infer D ? (D extends { pages: readonly { items: readonly (infer R)[] }[] } ? R : never) : never;

export function OperationRunsTable({ sessionId, aspect }: { sessionId: string; aspect: string }) {
  const runs = useSessionOperationRuns(sessionId, { aspect });
  const detail = useDetail<string>();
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
  const open: Run | null = items.find((run) => run.id === detail.shown) ?? null;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <ScrollArea fade horizontal className="min-h-0 flex-1" viewportClassName={`overflow-auto pr-3 ${LOCKED_HEADER}`} viewportProps={{ "data-slot": "scroll-pages" }}>
        <SettingsTable aria-label="Operation runs" columns={["auto", "14%", "12%", "5rem", "5rem", "6rem", "16%"]} minWidth={40}>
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
              <TableRow key={run.id} data-slot="operation-run" data-status={run.status} onActivate={() => detail.show(run.id)}>
                <TableCell>{operationLabel(run)}</TableCell>
                <TableCell>
                  <SettingsStatus label={run.status} tone={run.status === "failed" ? "bad" : run.status === "ok" ? "ok" : "idle"} />
                </TableCell>
                <TableCell>{run.trigger}</TableCell>
                <TableCell className="text-right tabular-nums">{run.attemptCount}</TableCell>
                <TableCell className="text-right tabular-nums">{formatTokens(run.usage.totalTokens)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatUsd(run.costUsd)}</TableCell>
                <TableCell>{formatTime(run.startedAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </SettingsTable>
      </ScrollArea>
      {runs.hasNextPage ? (
        <div>
          <Button type="button" size="sm" variant="outline" disabled={runs.isFetchingNextPage} onClick={() => void runs.fetchNextPage()}>
            Load more
          </Button>
        </div>
      ) : null}
      <DetailDialog
        open={open !== null}
        onOpenChange={(next) => (next ? undefined : detail.hide())}
        title={open === null ? "" : operationLabel(open)}
        badges={open === null ? undefined : <Badge variant={open.status === "failed" ? "destructive" : "secondary"}>{open.status}</Badge>}
        fields={open === null ? [] : [
          { label: "Id", value: open.id, mono: true, copy: true },
          { label: "Operation", value: open.operation, mono: true },
          { label: "Status", value: open.status },
          { label: "Trigger", value: open.trigger },
          { label: "Attempts", value: String(open.attemptCount) },
          { label: "Tokens", value: formatTokens(open.usage.totalTokens) },
          { label: "Cost", value: formatUsd(open.costUsd) },
          { label: "Started", value: formatTime(open.startedAt) },
          { label: "Finished", value: formatTime(open.finishedAt) },
        ]}
        blocks={open === null || open.skipReason === null ? undefined : [{ label: "Reason", text: open.skipReason }]}
      />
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
      <SheetContent side="right" showCloseButton={false} className="w-full overflow-hidden sm:max-w-3xl">
        <SheetHeader>
          <SheetTitle>{aspect.title} runs</SheetTitle>
          <SheetDescription>What the {aspect.title.toLowerCase()} operations ran in one session, newest first.</SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 px-4 pb-4">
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
        <SheetFooter className="shrink-0 flex-row justify-end border-t bg-muted/50">
          <SheetClose render={<Button type="button" variant="outline" />}>Close</SheetClose>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

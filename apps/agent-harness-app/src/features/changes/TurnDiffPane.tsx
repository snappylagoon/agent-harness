import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { offMessage } from "./Changes";
import { DiffView } from "./DiffView";
import { showTurnChanges } from "./Focus";

/** Query owns pending/error/success and retry; changing the identity cannot display an older file's answer. */
export function TurnDiffPane({ sessionId, turnId, path }: { sessionId: string; turnId: string; path: string }) {
  const client = useClient();
  const query = useQuery({ queryKey: [...keys.sessions.turnChanges(sessionId), "diff", turnId, path], queryFn: () => client.sessions.turnChanges.diff({ sessionId, turnId, path }), retry: false });
  const answer = query.data;
  const file = answer !== undefined && !("off" in answer) ? answer.files.find((one) => one.path === path) : undefined;
  return <div data-slot="turn-diff-pane" className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div className="flex h-(--chrome-height) shrink-0 items-center gap-2 border-b px-2"><span className="min-w-0 flex-1 truncate text-xs" title={path}>{path}</span><Button variant="outline" size="xs" onClick={() => showTurnChanges(sessionId, turnId)}>Turn changes and undo</Button></div>
    <div className="min-h-0 min-w-0 flex-1 overflow-auto p-2">
      {query.status === "pending" ? <p role="status" className="text-sm text-muted-foreground">Loading diff?</p> : query.status === "error" ? <div role="alert"><p>{query.error.message}</p><Button variant="outline" size="sm" onClick={() => void query.refetch()}>Try again</Button></div> : answer !== undefined && "off" in answer ? <p role="status">{offMessage(answer.off, answer.detail)}</p> : file === undefined ? <p>No diff is available for this file.</p> : <DiffView file={file} />}
    </div>
  </div>;
}

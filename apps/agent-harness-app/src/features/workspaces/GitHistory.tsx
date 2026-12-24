import { useQuery } from "@tanstack/react-query";
import { GitBranchIcon, GitCommitHorizontalIcon, RefreshCwIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tip } from "../sidebar/Tip";
import { useClient } from "../../client/ClientProvider";
import { projectGitHistoryQuery } from "../../client/GitBranches";
import type { GitHistory as GitHistoryData } from "../../client/GitBranches";
import { keys } from "../../client/Query";
import { useDisplayFormat } from "../localization/DisplayFormat";
import { pathLabel } from "./ProjectCheckouts";

export type GitHistoryProps =
  | { readonly sessionId: string; readonly projectId?: never; readonly workspace?: never; readonly title?: string }
  | { readonly projectId: string; readonly workspace?: string | null; readonly sessionId?: never; readonly title?: string };

export function GitHistory({ title, ...target }: GitHistoryProps) {
  const client = useClient();
  const display = useDisplayFormat();
  const sessionId = target.sessionId;
  const history = useQuery<GitHistoryData>(
    sessionId === undefined
      ? projectGitHistoryQuery(client, target.projectId!, target.workspace ?? null)
      : {
          queryKey: keys.sessions.gitHistory(sessionId),
          queryFn: ({ signal }) => client.sessions.branches.history({ sessionId }, { signal }),
          retry: false,
        },
  );
  return (
    <div className="space-y-4 p-3">
      <header className="flex items-center justify-between gap-2">
        <h2 className="min-w-0 truncate text-sm font-medium" title={title}>{title ?? "Git history"}</h2>
        <Tip label="Refresh Git history">
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Refresh Git history" disabled={history.isFetching} onClick={() => void history.refetch()}>
            <RefreshCwIcon aria-hidden />
          </Button>
        </Tip>
      </header>
      {history.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading Git history…</p> : null}
      {history.isError ? <p role="alert" className="text-sm text-destructive">Could not read Git history.</p> : null}
      {history.data?.repos.length === 0 ? <p className="text-sm text-muted-foreground">{sessionId === undefined ? "This project has no Git checkout." : "This session has no Git checkout."}</p> : null}
      {history.data?.repos.map((repo) => (
        <section key={repo.path} aria-label={pathLabel(repo.path)} className="min-w-0 space-y-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2" title={repo.path}>
            <h3 className="min-w-0 truncate text-sm">{pathLabel(repo.path)}</h3>
            <Badge variant="outline" className="min-w-0 max-w-full gap-1" title={repo.branch ?? undefined}>
              <GitBranchIcon aria-hidden className="shrink-0" />
              <span className="truncate">{repo.branch ?? "Detached HEAD"}</span>
            </Badge>
          </div>
          {repo.commits.length === 0 ? <p className="text-sm text-muted-foreground">No commits yet.</p> : (
            <ol aria-label="Commits" className="ml-2 border-l">
              {repo.commits.map((commit) => (
                <li key={commit.id} className="relative min-w-0 space-y-1 py-2 pl-4">
                  <GitCommitHorizontalIcon aria-hidden className="absolute top-2.5 -left-2 size-4 rounded-full bg-background text-muted-foreground" />
                  <p className="break-words text-sm">{commit.subject || "Untitled commit"}</p>
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <code title={commit.id}>{commit.id.slice(0, 8)}</code>
                    <span className="min-w-0 truncate" title={commit.author}>{commit.author}</span>
                    <time dateTime={commit.committedAt} title={display.formatTime(commit.committedAt)}>{display.formatShort(commit.committedAt)}</time>
                    {commit.parentIds.length > 1 ? <Badge variant="secondary">Merge</Badge> : null}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>
      ))}
    </div>
  );
}

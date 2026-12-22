import { RefreshCwIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

import type { GitDiffScope, GitTarget } from "../../client/Git";
import { useGitDiff } from "../../client/Git";
import { DiffView } from "../changes/DiffView";

export const GIT_DIFF_EMPTY_TEXT = "No changes in this scope.";

/** Read-only working-tree diff in the dock. Paths and hunks are plain text: `DiffView` renders them as text. */
export function GitDiffPane({ target, repo, scope, path }: {
  readonly target: GitTarget;
  readonly repo: string;
  readonly scope: GitDiffScope;
  readonly path: string | null;
}) {
  const query = useGitDiff(target, repo, scope, path);
  const files = query.data?.files ?? [];
  return (
    <div data-slot="git-diff-pane" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-(--chrome-height) shrink-0 items-center gap-2 border-b px-2">
        <span className="min-w-0 flex-1 truncate text-xs" title={path ?? repo}>{path ?? "All changes"}</span>
        <span className="shrink-0 text-xs text-muted-foreground">{scope}</span>
        <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height) shrink-0" aria-label="Refresh diff" onClick={() => void query.refetch()}>
          <RefreshCwIcon aria-hidden />
        </Button>
      </div>
      <div className="min-h-0 min-w-0 flex-1 overflow-auto p-2">
        {query.status === "pending" ? (
          <p role="status" className="text-sm text-muted-foreground">Loading diff…</p>
        ) : query.status === "error" ? (
          <div role="alert" className="flex flex-col items-start gap-2 text-sm">
            <p>{query.error.message}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>Try again</Button>
          </div>
        ) : files.length === 0 ? (
          <p role="status" className="text-sm text-muted-foreground">{GIT_DIFF_EMPTY_TEXT}</p>
        ) : (
          <ul className="flex flex-col gap-4">
            {files.map((file) => (
              <li key={file.path} data-file={file.path} className="flex flex-col gap-1">
                {path === null ? <p className="truncate text-xs font-medium" title={file.path}>{file.path}</p> : null}
                {file.truncated ? <p className="text-xs text-muted-foreground">This file is cut at 1 MiB.</p> : null}
                <DiffView file={file} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

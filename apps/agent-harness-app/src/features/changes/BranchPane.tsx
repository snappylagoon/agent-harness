import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";

import { branchRows, branchSummary, truncatedMarker } from "./BranchView";
import type { BranchRepo, BranchRow } from "./BranchView";
import { BranchViewState } from "./BranchView";
import { offMessage } from "./Changes";
import type { DiffFile } from "./Changes";
import { DiffView } from "./DiffView";
import { useBranchChanges } from "./useBranchChanges";
import type { BranchDiffAnswer } from "./useBranchChanges";

// The Branch view of the Changes pane (docs/APP.md, "Changes pane"): what the branch of each repo of the task folder changed since its base, one list per repo, each
// with a summary. A file opens its diff on demand. Four states: Loading, Ready, Truncated (the host cut the list: the marker says how many files are not shown), Error.

type Opened = { readonly file: DiffFile } | { readonly message: string } | null;
type Shown = { readonly repo: string; readonly path: string };

function BranchFileRow({ row, shown, onOpen }: { row: BranchRow; shown: boolean; onOpen: () => void }) {
  return (
    <li>
      <button type="button" data-slot="branch-file" data-path={row.path} aria-expanded={shown} onClick={onOpen} className="flex w-full items-baseline gap-2 rounded px-1 py-0.5 text-left text-xs hover:bg-muted">
        <span className="min-w-0 flex-1 truncate font-mono">{row.path}</span>
        <span className="text-muted-foreground">{row.status}</span>
        <span className="tabular-nums text-muted-foreground">{row.counts}</span>
      </button>
    </li>
  );
}

/** The diff of the file that is open, read when it opens. */
function OpenedBranchDiff({ repo, path, diff }: { repo: string; path: string; diff: (path: string, repo?: string) => Promise<BranchDiffAnswer> }) {
  const [opened, setOpened] = useState<Opened>(null);
  useEffect(() => {
    let live = true;
    const done = (answer: BranchDiffAnswer): void => {
      if (live) {
        setOpened("off" in answer ? { message: offMessage(answer.off, answer.detail) } : { file: answer });
      }
    };
    diff(path, repo).then(done, (error: unknown) => live && setOpened({ message: error instanceof Error ? error.message : "The diff could not be read." }));
    return () => {
      live = false;
    };
  }, [repo, path, diff]);
  return opened === null ? null : "file" in opened ? <DiffView file={opened.file} /> : <p className="text-xs text-muted-foreground">{opened.message}</p>;
}

function RepoList({ repo, shown, setShown, diff }: { repo: BranchRepo; shown: Shown | null; setShown: (next: Shown | null) => void; diff: (path: string, repo?: string) => Promise<BranchDiffAnswer> }) {
  const open = shown?.repo === repo.repo ? shown : null;
  return (
    <section data-slot="branch-repo" data-repo={repo.repo} className="flex flex-col gap-1 rounded-md border p-2">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="min-w-0 flex-1 truncate font-medium">
          {repo.repo}
          {repo.branch === null ? "" : ` (${repo.branch})`}
        </span>
        <span data-slot="branch-summary" className="shrink-0 text-muted-foreground">
          {branchSummary(repo)}
        </span>
      </div>
      {repo.base === null ? <p className="text-xs text-muted-foreground">No base is recorded for this branch.</p> : null}
      <ul className="flex flex-col">
        {branchRows(repo).map((row) => (
          <BranchFileRow key={row.path} row={row} shown={open?.path === row.path} onOpen={() => setShown(open?.path === row.path ? null : { repo: repo.repo, path: row.path })} />
        ))}
      </ul>
      {repo.truncated ? (
        <p data-slot="branch-truncated" className="text-xs text-muted-foreground">
          {truncatedMarker(repo.omitted)}
        </p>
      ) : null}
      {open === null ? null : <OpenedBranchDiff key={`${open.repo}/${open.path}`} repo={open.repo} path={open.path} diff={diff} />}
    </section>
  );
}

export function BranchPane({ sessionId }: { sessionId: string }) {
  const { view, retry, diff } = useBranchChanges(sessionId);
  const [shown, setShown] = useState<Shown | null>(null);
  switch (view.state) {
    case BranchViewState.Loading:
      return <p data-slot="branch-loading" className="p-4 text-sm text-muted-foreground">Loading branch changes</p>;
    case BranchViewState.Error:
      return (
        <div data-slot="branch-error" role="status" className="flex flex-col items-start gap-2 p-4 text-sm text-muted-foreground">
          <p>{view.message}</p>
          <Button type="button" size="xs" variant="outline" onClick={retry}>
            Try again
          </Button>
        </div>
      );
    case BranchViewState.Ready:
    case BranchViewState.Truncated:
      return view.repos.length === 0 ? (
        <p data-slot="branch-empty" className="p-4 text-sm text-muted-foreground">The task folder has no repo.</p>
      ) : (
        <div data-slot="branch-pane" className="flex flex-col gap-3 p-2">
          {view.repos.map((repo) => (
            <RepoList key={repo.repo} repo={repo} shown={shown} setShown={setShown} diff={diff} />
          ))}
        </div>
      );
  }
}

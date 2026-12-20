import { FolderOpenIcon, RefreshCwIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { native } from "../../native/Native";
import { checkoutPathKey, pathLabel, useProjectBranchList, useProjectWorkspaceList } from "./ProjectCheckouts";

export function ProjectBranchInventory({ projectId }: { readonly projectId: string }) {
  const git = useProjectBranchList(projectId);
  const workspaces = useProjectWorkspaceList(projectId).data;
  const locations = new Map((workspaces?.items ?? []).flatMap((workspace) =>
    workspace.repos.filter((repo) => repo.worktree ?? repo.kind === "git").map((repo) => [checkoutPathKey(repo.path), workspace.name] as const),
  ));
  const rows = (git.data?.repos ?? []).flatMap((repo) => repo.branches.map((branch) => ({
    key: `${repo.path}|${branch.name}`,
    repo: repo.path,
    branch: branch.name,
    path: branch.current ? repo.path : branch.checkedOutIn,
    current: branch.current,
  })));
  if (git.isPending) return <p role="status" className="p-3 text-sm text-muted-foreground">Loading Git branches</p>;
  if (git.isError) return <div role="alert" className="flex items-center justify-between gap-2 p-3 text-sm">Could not load Git branches.<Button variant="outline" size="sm" onClick={() => void git.refetch()}>Retry</Button></div>;
  return (
    <>
    <div className="flex h-(--chrome-height) items-center justify-end px-2">
      <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label="Refresh Git branches" onClick={() => void git.refetch()}><RefreshCwIcon aria-hidden /></Button>
    </div>
    {rows.length === 0 ? <p className="p-3 text-sm text-muted-foreground">No local Git branches.</p> : <Table aria-label="Project Git branches">
      <TableHeader><TableRow><TableHead>Branch</TableHead><TableHead>Checkout</TableHead><TableHead><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader>
      <TableBody>
        {rows.map((row) => {
          const path = row.path;
          const workspace = path === null ? undefined : locations.get(checkoutPathKey(path));
          return (
            <TableRow key={row.key}>
              <TableCell className="max-w-40 align-top">
                <span className="block truncate font-medium" title={row.branch}>{row.branch}</span>
                <span className="block truncate text-xs text-muted-foreground" title={row.repo}>{pathLabel(row.repo)}</span>
              </TableCell>
              <TableCell className="max-w-48 truncate text-xs text-muted-foreground" title={path ?? undefined}>
                {path === null ? "Not checked out" : workspace ?? (row.current ? "Project checkout" : pathLabel(path))}
              </TableCell>
              <TableCell>
                {path === null ? null : <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label={`Open folder for ${row.branch}`} onClick={() => void native.openPath(path)}><FolderOpenIcon aria-hidden /></Button>}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>}
    </>
  );
}

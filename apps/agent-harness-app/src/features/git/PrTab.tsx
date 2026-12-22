import { GitPullRequestIcon } from "lucide-react";

import { pathLabel } from "../workspaces/ProjectCheckouts";

export function PrTab({ repoPath, branch }: { readonly repoPath: string | null; readonly branch: string | null }) {
  return (
    <div className="flex flex-col items-center gap-2 p-6 text-center text-sm text-muted-foreground">
      <GitPullRequestIcon aria-hidden className="size-6" />
      <p className="max-w-full break-words">
        {repoPath === null ? "No Git repository." : `${pathLabel(repoPath)} · ${branch ?? "Detached HEAD"}`}
      </p>
      <p>Pull requests are not available here yet.</p>
    </div>
  );
}

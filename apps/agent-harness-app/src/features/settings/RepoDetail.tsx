import { Badge } from "@/components/ui/badge";

import type { DetailField } from "../inspect/DetailDialog";
import { branchLine, forgeName, REPO_KIND_LABEL, remoteLine, type RepoView } from "./Projects";

// What the detail of a linked repo or folder says (the Folders modal of a project and the repos of a project): name, path, kind, branch, remotes with their forge.

export function RemoteList({ repo }: { repo: RepoView }) {
  if (repo.detected === null || repo.detected.remotes.length === 0) {
    return <span>–</span>;
  }
  return (
    <ul className="flex flex-col gap-1">
      {repo.detected.remotes.map((remote) => (
        <li key={remote.name} className="flex flex-wrap items-center gap-1">
          <span className="font-mono">{remoteLine({ ...remote, forge: null })}</span>
          {remote.forge === null ? null : <Badge variant="outline">{forgeName(remote.forge)}</Badge>}
        </li>
      ))}
    </ul>
  );
}

export const repoDetailFields = (repo: RepoView): readonly DetailField[] => [
  { label: "Name", value: repo.name },
  { label: "Kind", value: REPO_KIND_LABEL[repo.kind] },
  { label: "Path", value: repo.path, mono: true, copy: true, wide: true },
  { label: "Branch", value: branchLine(repo) ?? "–" },
  { label: "Remotes", value: <RemoteList repo={repo} />, wide: true },
];

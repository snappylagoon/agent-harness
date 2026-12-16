import type { Script } from "@agent-harness/client-sdk/testing";
import type { MethodResult } from "@agent-harness/client-sdk";

import type { DemoContext } from "./Context";

// The branch changes of the demo world (`sessions.branch_changes.*`): a session in a task folder has one small fixed answer per repo of the folder; a session
// in a shared folder (no task folder) gets `{ off: "no_folder" }`, as the host answers. Nothing is read from a disk.

type Listed = Exclude<MethodResult<"sessions.branch_changes.list">, { off: string }>;
type Diffed = Exclude<MethodResult<"sessions.branch_changes.diff">, { off: string }>;

const FILES: Listed["repos"][number]["files"] = [
  { path: "src/index.ts", status: "modified", added: 12, removed: 3 },
  { path: "src/Feature.ts", status: "added", added: 40, removed: 0 },
  { path: "docs/old.md", status: "deleted", added: 0, removed: 8 },
];

export function createBranchChanges(context: DemoContext): Script {
  const reposOf = (sessionId: string): { name: string; branch: string | null }[] | null => context.taskFolderOf?.(sessionId)?.repos ?? null;
  return {
    "sessions.branch_changes.list": (params) => {
      const repos = reposOf((params as { sessionId: string }).sessionId);
      return repos === null
        ? { off: "no_folder" }
        : { repos: repos.map((repo) => ({ repo: repo.name, branch: repo.branch, base: "main", files: FILES.map((file) => ({ ...file })), truncated: false, omitted: 0 })) };
    },
    "sessions.branch_changes.diff": (params) => {
      const { sessionId, path, repo } = params as { sessionId: string; path: string; repo?: string };
      const repos = reposOf(sessionId);
      if (repos === null) {
        return { off: "no_folder" };
      }
      const answer: Diffed = {
        path,
        status: "modified",
        added: 1,
        removed: 1,
        binary: false,
        hunks: [{ header: "@@ -1 +1 @@", lines: [{ kind: "removed", text: "const before = 1;" }, { kind: "added", text: "const after = 2;" }] }],
        repo: repo ?? repos[0]?.name ?? "",
        truncated: false,
      };
      return answer;
    },
  };
}

import type { Script } from "@agent-harness/client-sdk/testing";
import { fail } from "@agent-harness/client-sdk/testing";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { EventType } from "@agent-harness/event-bus";

import type { DemoContext } from "./Context";


type Change = "added" | "modified" | "deleted" | "untracked";
type DemoFile = { path: string; staged: Change | null; unstaged: Change | null; added: number; removed: number };
type DemoRepoTree = { branch: string; files: DemoFile[]; ahead: number; behind: number; commits: number };
type Target = { sessionId: string } | { projectId: string; workspace?: string };

export const DEMO_COMMIT_MESSAGE = "Add the search feature and tidy the readme";

const initial = (branch: string | null): DemoRepoTree => ({
  branch: branch ?? "main",
  ahead: 1,
  behind: 0,
  commits: 1,
  files: [
    { path: "src/index.ts", staged: null, unstaged: "modified", added: 12, removed: 3 },
    { path: "src/Feature.ts", staged: "added", unstaged: null, added: 40, removed: 0 },
    { path: "README.md", staged: "modified", unstaged: "modified", added: 4, removed: 1 },
    { path: "notes/todo.md", staged: null, unstaged: "untracked", added: 5, removed: 0 },
  ],
});

const WIRE: Record<Change, string> = { added: "added", modified: "modified", deleted: "deleted", untracked: "added" };

/** The Git working tree of the demo: a mutable in-memory tree per repo folder, so the Changes tab can be driven end to end. */
export function createGit(context: DemoContext): Script {
  const trees = new Map<string, DemoRepoTree>();
  const reposOf = (target: Target): { path: string; branch: string | null }[] =>
    "sessionId" in target ? (context.gitReposOf?.(target.sessionId) ?? []) : (context.projectGitReposOf?.(target.projectId, target.workspace) ?? []);
  const treeOf = (target: Target, path: string): DemoRepoTree => {
    const repo = reposOf(target).find((one) => one.path === path);
    if (repo === undefined) throw fail(AiErrorCode.InvalidInput, "repo is not a folder of this target");
    let tree = trees.get(path);
    if (tree === undefined) {
      tree = initial(repo.branch);
      trees.set(path, tree);
    }
    return tree;
  };
  const refuseDuringTurn = (target: Target): void => {
    if ("sessionId" in target && [...context.turns.values()].some((turn) => turn.sessionId === target.sessionId && !turn.ended)) {
      throw fail(AiErrorCode.TurnInProgress, "a turn of this session runs: wait for it to finish");
    }
  };
  const announce = (target: Target, repo: string): void => {
    const data = "sessionId" in target ? { session_id: target.sessionId, repo } : { project_id: target.projectId, workspace: target.workspace ?? null, repo };
    context.publish?.(EventType.GitWorkingTreeChanged, "sessionId" in target ? target.sessionId : target.projectId, data);
  };
  const statusOf = (path: string, tree: DemoRepoTree) => {
    const dirty = tree.files.length > 0;
    return {
      path,
      branch: tree.branch,
      detached: false,
      upstream: { name: `origin/${tree.branch}`, ahead: tree.ahead, behind: tree.behind },
      mergeBase: { ref: "main", behindBase: dirty ? null : 0 },
      state: dirty ? "dirty" : "clean",
      files: tree.files.map((file) => ({ path: file.path, stagedStatus: file.staged, unstagedStatus: file.unstaged, added: file.added, removed: file.removed, binary: false })),
      truncated: false,
      omitted: 0,
    };
  };
  const pick = (tree: DemoRepoTree, paths: readonly string[] | undefined): DemoFile[] => (paths === undefined || paths.length === 0 ? tree.files : tree.files.filter((file) => paths.includes(file.path)));
  const settle = (tree: DemoRepoTree): void => {
    tree.files = tree.files.filter((file) => file.staged !== null || file.unstaged !== null);
  };

  return {
    "git.status": (params) => {
      const { target, repo } = params as { target: Target; repo?: string };
      const repos = reposOf(target).filter((one) => repo === undefined || one.path === repo);
      return { repos: repos.map((one) => statusOf(one.path, treeOf(target, one.path))) };
    },
    "git.diff": (params) => {
      const { target, repo, path, scope } = params as { target: Target; repo: string; path?: string; scope: "unstaged" | "staged" | "all" };
      const files = treeOf(target, repo).files.filter((file) => (path === undefined || file.path === path) && (scope === "all" || (scope === "staged" ? file.staged !== null : file.unstaged !== null)));
      return {
        files: files.map((file) => {
          const change = (scope === "staged" ? file.staged : file.unstaged ?? file.staged) ?? "modified";
          return {
            path: file.path,
            status: WIRE[change],
            added: file.added,
            removed: file.removed,
            binary: false,
            truncated: false,
            hunks: [{ header: `@@ -1,${file.removed} +1,${file.added} @@`, lines: [...(file.removed > 0 ? [{ kind: "removed", text: `const before = "${file.path}";` }] : []), { kind: "added", text: `const after = "${file.path}";` }] }],
          };
        }),
      };
    },
    "git.stage": (params) => {
      const { target, repo, paths } = params as { target: Target; repo: string; paths?: string[] };
      const tree = treeOf(target, repo);
      refuseDuringTurn(target);
      for (const file of pick(tree, paths)) {
        if (file.unstaged !== null) {
          file.staged = file.unstaged === "untracked" ? "added" : file.unstaged;
          file.unstaged = null;
        }
      }
      announce(target, repo);
      return statusOf(repo, tree);
    },
    "git.unstage": (params) => {
      const { target, repo, paths } = params as { target: Target; repo: string; paths?: string[] };
      const tree = treeOf(target, repo);
      refuseDuringTurn(target);
      for (const file of pick(tree, paths)) {
        if (file.staged !== null) {
          file.unstaged = file.staged === "added" ? "untracked" : file.staged;
          file.staged = null;
        }
      }
      announce(target, repo);
      return statusOf(repo, tree);
    },
    "git.discard": (params) => {
      const { target, repo, paths, includeUntracked } = params as { target: Target; repo: string; paths: string[]; includeUntracked?: boolean };
      const tree = treeOf(target, repo);
      refuseDuringTurn(target);
      for (const file of pick(tree, paths)) {
        if (file.unstaged === "untracked" && includeUntracked !== true) continue;
        file.unstaged = null;
      }
      settle(tree);
      announce(target, repo);
      return statusOf(repo, tree);
    },
    "git.commit": (params) => {
      const { target, repo, message, stageAll } = params as { target: Target; repo: string; message: string; amend?: boolean; stageAll?: boolean };
      const tree = treeOf(target, repo);
      refuseDuringTurn(target);
      if (message.trim() === "") throw fail(AiErrorCode.InvalidInput, "Commit message is empty.");
      if (stageAll === true) {
        for (const file of tree.files) {
          if (file.unstaged !== null) {
            file.staged = file.unstaged === "untracked" ? "added" : file.unstaged;
            file.unstaged = null;
          }
        }
      }
      if (!tree.files.some((file) => file.staged !== null)) throw fail(AiErrorCode.NothingToCommit, "Nothing is staged to commit.");
      for (const file of tree.files) file.staged = null;
      settle(tree);
      tree.ahead += 1;
      tree.commits += 1;
      announce(target, repo);
      return { sha: `d3m0c0mm17${String(tree.commits).padStart(30, "0")}`, subject: message.trim().split("\n")[0] ?? "", status: statusOf(repo, tree) };
    },
    "git.sync": (params) => {
      const { target, repo, action } = params as { target: Target; repo: string; action: "fetch" | "pull" | "push" };
      const tree = treeOf(target, repo);
      if (action === "pull") refuseDuringTurn(target);
      if (action === "pull") tree.behind = 0;
      if (action === "push") tree.ahead = 0;
      announce(target, repo);
      return statusOf(repo, tree);
    },
    "git.branches.create": (params) => {
      const { target, repo, name, checkout } = params as { target: Target; repo: string; name: string; checkout?: boolean };
      const tree = treeOf(target, repo);
      if (name.trim() === "" || /[\s~^:?*[\\]|\.\.|\/\/|\.lock$/.test(name)) throw fail(AiErrorCode.InvalidInput, `Invalid branch name: ${name}`);
      if (checkout !== false) {
        refuseDuringTurn(target);
        const from = tree.branch;
        tree.branch = name;
        tree.ahead = 0;
        const data = "sessionId" in target ? { session_id: target.sessionId, repo, from, to: name } : { project_id: target.projectId, workspace: target.workspace ?? null, repo, from, to: name };
        context.publish?.("sessionId" in target ? EventType.SessionBranchSwitched : EventType.ProjectBranchSwitched, "sessionId" in target ? target.sessionId : target.projectId, data);
      }
      return statusOf(repo, tree);
    },
    "git.commit_message": (params) => {
      const { target, repo, scope } = params as { target: Target; repo: string; scope?: "staged" | "all" };
      const tree = treeOf(target, repo);
      if (!tree.files.some((file) => (scope === "all" ? true : file.staged !== null))) throw fail(AiErrorCode.NothingToCommit, "there is no diff to describe");
      return { message: DEMO_COMMIT_MESSAGE };
    },
  };
}

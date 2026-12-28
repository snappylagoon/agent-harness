import { definePlugin } from "@agent-harness/kernel";
import type { IProjectTypeEntry } from "@agent-harness/kernel";

import { ProjectRepoKind } from "@agent-harness/core";

import { existsSync } from "node:fs";

import { runGitAsync } from "@agent-harness/project-git/GitAsync";
import type { GitRunnerLike } from "@agent-harness/project-git/GitAsync";
import { probeGitAsync } from "@agent-harness/project-git/Probe";
import { parseRemoteUrl, readRemotes } from "@agent-harness/project-git/Remotes";

export interface IProjectTypesOptions {
  readonly runGit?: GitRunnerLike;
}

const CODING_PRIORITY = 10;
const FOLDER_PRIORITY = 1000;

export function codingType(runGit: GitRunnerLike = runGitAsync): IProjectTypeEntry {
  return {
    priority: CODING_PRIORITY,
    async detect(path) {
      const probe = await probeGitAsync(path, { runGit });
      if (probe.kind === "error") throw new Error(probe.message);
      if (probe.kind !== "repo") return null;
      const remotes = (await readRemotes(probe.root, runGit)).map((remote) => {
        const parsed = remote.parsed ?? parseRemoteUrl(remote.url);
        return { name: remote.name, url: remote.url, host: parsed?.host ?? null, owner: parsed?.owner ?? null, repo: parsed?.repo ?? null, forge: parsed?.forge ?? null };
      });
      return {
        kind: ProjectRepoKind.Git,
        detected: { root: probe.root, branch: probe.branch, defaultBranch: probe.defaultBranch, linkedWorktree: probe.linkedWorktree, mainCheckout: probe.mainCheckout, remotes },
      };
    },
  };
}

export function folderType(): IProjectTypeEntry {
  return { priority: FOLDER_PRIORITY, detect: (path) => (existsSync(path) ? { kind: ProjectRepoKind.Folder, detected: {} } : null) };
}

export default definePlugin<IProjectTypesOptions>({
  name: "projects",
  inject: ["projectTypes"],
  capabilities: [],
  apply(ctx, options) {
    ctx.projectTypes.register("coding", codingType(options?.runGit), ctx);
    ctx.projectTypes.register("folder", folderType(), ctx);
  },
});

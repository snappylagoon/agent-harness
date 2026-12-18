import { definePlugin } from "@agent-harness/kernel";
import type { IProjectTypeEntry } from "@agent-harness/kernel";

import { ProjectRepoKind } from "@agent-harness/core";

import { existsSync } from "node:fs";

import { runGit as defaultRunGit } from "./Git";
import type { GitRunner } from "./Git";
import { probeGit } from "./Probe";
import { parseRemoteUrl, readRemotes } from "./Remotes";

export interface IProjectTypesOptions {
  /** The git runner (a test passes a fake); the real `git` executable by default. */
  readonly runGit?: GitRunner;
}

/** The type id and priority of the git type: first. */
const CODING_PRIORITY = 10;
/** The folder type is the fallback: last. */
const FOLDER_PRIORITY = 1000;

/**
 * The git type: a folder inside a working tree is a `git` repo, with what the probe and the remotes say. A folder git does not
 * know (not a repo, a bare repo, git unavailable) is not claimed. A refusal of git (`dubious ownership`) throws, so the caller
 * can show git's message (`detectProjectType` reports it in `skipped`) instead of calling the folder plain.
 */
export function codingType(runGit: GitRunner = defaultRunGit): IProjectTypeEntry {
  return {
    priority: CODING_PRIORITY,
    detect(path) {
      const probe = probeGit(path, { runGit });
      if (probe.kind === "error") throw new Error(probe.message);
      if (probe.kind !== "repo") return null;
      const remotes = readRemotes(probe.root, runGit).map((remote) => {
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

/** The folder type: any existing path is a plain folder. */
export function folderType(): IProjectTypeEntry {
  return { priority: FOLDER_PRIORITY, detect: (path) => (existsSync(path) ? { kind: ProjectRepoKind.Folder, detected: {} } : null) };
}

/** Plugin `projects`: registers the built-in project types `coding` (git) and `folder` in the `projectTypes` registry. */
export default definePlugin<IProjectTypesOptions>({
  name: "projects",
  inject: ["projectTypes"],
  capabilities: [],
  apply(ctx, options) {
    ctx.projectTypes.register("coding", codingType(options?.runGit), ctx);
    ctx.projectTypes.register("folder", folderType(), ctx);
  },
});

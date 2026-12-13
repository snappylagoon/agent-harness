import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runGit } from "@agent-harness/plugin-projects";

/** Helpers of the projects golden tests (G60): real temp git repositories, made with `git init`, never a fixture folder. */

/** A remote of the same shape as a clone from GitHub: `git remote add origin` only, nothing is fetched. */
export const GITHUB_ORIGIN = "git@github.com:acme/api.git";

export type RepoSpec = {
  /** The repo's folder name inside `parent`. */
  readonly name: string;
  /** Files committed on `main`: name to text. */
  readonly files: Readonly<Record<string, string>>;
  /** The url of `origin`; none for a repo with no remote. */
  readonly origin?: string;
};

/** A git repo with one commit on `main`, in `<parent>/<name>`; returns its real path. */
export function makeRepo(parent: string, spec: RepoSpec): string {
  const path = join(parent, spec.name);
  mkdirSync(path, { recursive: true });
  for (const [file, text] of Object.entries(spec.files)) {
    writeFileSync(join(path, file), text, "utf8");
  }
  runGit(["init", "-q", "-b", "main"], path);
  if (spec.origin !== undefined) {
    runGit(["remote", "add", "origin", spec.origin], path);
  }
  runGit(["add", "."], path);
  runGit(["-c", "user.name=golden", "-c", "user.email=golden@example.com", "commit", "-q", "-m", "first"], path);
  return realpathSync(path);
}

/** The trimmed standard output of git in `cwd`. */
export const git = (cwd: string, ...args: string[]): string => runGit(args, cwd).trim();

/** Two paths name the same place (a Windows path is case-insensitive and may use either slash). */
export const samePath = (a: string, b: string): boolean => a.replaceAll("\\", "/").toLowerCase() === b.replaceAll("\\", "/").toLowerCase();

/** Whether `path` is `folder` or inside it. */
export const isInside = (path: string, folder: string): boolean => {
  const norm = (value: string): string => value.replaceAll("\\", "/").toLowerCase().replace(/\/+$/, "");
  return norm(path) === norm(folder) || norm(path).startsWith(`${norm(folder)}/`);
};

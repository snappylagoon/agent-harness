import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runGit } from "@agent-harness/plugin-projects";


export const GITHUB_ORIGIN = "git@github.com:acme/api.git";

export type RepoSpec = {
  readonly name: string;
  readonly files: Readonly<Record<string, string>>;
  readonly origin?: string;
};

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

export const git = (cwd: string, ...args: string[]): string => runGit(args, cwd).trim();

export const samePath = (a: string, b: string): boolean => a.replaceAll("\\", "/").toLowerCase() === b.replaceAll("\\", "/").toLowerCase();

export const isInside = (path: string, folder: string): boolean => {
  const norm = (value: string): string => value.replaceAll("\\", "/").toLowerCase().replace(/\/+$/, "");
  return norm(path) === norm(folder) || norm(path).startsWith(`${norm(folder)}/`);
};

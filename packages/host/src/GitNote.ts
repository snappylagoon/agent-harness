import { join, resolve } from "node:path";
import { existsSync } from "node:fs";

import type { AiTurnNote } from "@agent-harness/agent";

import type { GitRepoState } from "./GitReader";
import { NoteName } from "./NoteName";
import type { SessionNoteContext } from "./Notes";

export const GIT_STATUS_CAP = 20;
export const GIT_COMMITS_CAP = 5;
export const GIT_SUBJECT_CAP = 100;
const SHA_LENGTH = 7;

export const GIT_NOTE_HEADER = "This is a snapshot taken when the session started or the branch changed. It does not update: run git for the live state.";

const SECRET_NAME = [/^\.env(\..*)?$/i, /\.pem$/i, /\.key$/i, /^id_rsa/i, /^id_ed25519/i, /\.p12$/i, /^credentials.*\.json$/i];

export function isSecretPath(path: string): boolean {
  const name = path.replace(/\\/g, "/").split("/").pop() ?? path;
  return SECRET_NAME.some((pattern) => pattern.test(name));
}

function pathOfStatus(line: string): string {
  const rest = line.slice(3);
  const arrow = rest.lastIndexOf(" -> ");
  return (arrow < 0 ? rest : rest.slice(arrow + 4)).replace(/^"|"$/g, "");
}

function renderRepo(repo: GitRepoState): string[] {
  const lines = [`repo: ${repo.name} (${repo.root})`];
  const field = (key: string, value: string | null) => {
    if (value !== null) lines.push(`  ${key}: ${value}`);
  };
  field("branch", repo.branch);
  field("default_branch", repo.defaultBranch);
  field("user_name", repo.userName);
  const status = repo.changes.filter((line) => !isSecretPath(pathOfStatus(line)));
  if (status.length > 0) {
    lines.push("  status:", ...status.slice(0, GIT_STATUS_CAP).map((line) => `    ${line}`));
    if (status.length > GIT_STATUS_CAP) lines.push(`    ... and ${status.length - GIT_STATUS_CAP} more`);
  }
  if (repo.commits.length > 0) {
    lines.push("  recent_commits:");
    for (const commit of repo.commits.slice(0, GIT_COMMITS_CAP)) {
      lines.push(`    ${commit.sha.slice(0, SHA_LENGTH)} ${commit.subject.slice(0, GIT_SUBJECT_CAP)}`);
    }
  }
  return lines;
}

export function renderGitNote(repos: readonly GitRepoState[], header: string = GIT_NOTE_HEADER): string {
  return [header, ...repos.flatMap(renderRepo)].join("\n");
}

const snapshots = new Map<string, { readonly key: string; readonly text: string }>();

export function forgetGitSnapshot(sessionId: string): void {
  snapshots.delete(sessionId);
}

export function pathsOf(context: SessionNoteContext): string[] {
  const project = context.project;
  if (project !== null) {
    return project.repos.map((repo) => {
      if (project.workspace === null) return repo.path;
      const worktree = join(project.folder, repo.name);
      return existsSync(worktree) ? worktree : repo.path;
    });
  }
  return [...(context.workspace === null ? [] : [context.workspace]), ...(context.folders ?? []).map((folder) => folder.path)];
}

const keyOf = (repos: readonly GitRepoState[]): string => repos.map((repo) => `${repo.root}|${repo.branch ?? "none"}|${repo.head ?? "none"}`).join("\n");

export async function gitNote(context: SessionNoteContext): Promise<AiTurnNote | null> {
  const found = await Promise.all(pathsOf(context).map((path) => context.git.read(path)));
  const repos: GitRepoState[] = [];
  const seen = new Set<string>();
  for (const repo of found) {
    if (repo === null) continue;
    const id = resolve(repo.root);
    if (seen.has(id)) continue;
    seen.add(id);
    repos.push(repo);
  }
  if (repos.length === 0) {
    return null;
  }
  const sessionId = String(context.session.id);
  const key = keyOf(repos);
  const stored = snapshots.get(sessionId);
  if (stored !== undefined && stored.key === key) {
    return { name: NoteName.Git, text: stored.text, idle: false };
  }
  const text = context.redact(renderGitNote(repos));
  snapshots.set(sessionId, { key, text });
  return { name: NoteName.Git, text, idle: false };
}

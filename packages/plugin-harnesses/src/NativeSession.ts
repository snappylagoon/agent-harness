import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const MAX_DIRECTORIES = 2000;

/** True when a file named `<id>.jsonl` (or ending `-<id>.jsonl`) lives under `root`, searched to a bounded size. */
export function sessionFileUnder(root: string, id: string): boolean {
  if (!existsSync(root)) return false;
  const pending = [root];
  let seen = 0;
  while (pending.length > 0 && seen < MAX_DIRECTORIES) {
    const directory = pending.pop() as string;
    seen += 1;
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) pending.push(join(directory, entry.name));
      else if (entry.name === `${id}.jsonl` || entry.name.endsWith(`-${id}.jsonl`)) return true;
    }
  }
  return false;
}

/** Claude Code keeps a session as `<config>/projects/<folder>/<id>.jsonl`. */
export function claudeSessionExists(id: string, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return sessionFileUnder(join(env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects"), id);
}

/** Codex keeps a thread as `<home>/sessions/<y>/<m>/<d>/rollout-<time>-<id>.jsonl`. */
export function codexSessionExists(id: string, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return sessionFileUnder(join(env.CODEX_HOME ?? join(homedir(), ".codex"), "sessions"), id);
}

/** The options without `resume` when the CLI no longer has that session: the harness then starts from our own history. */
export function withoutMissingResume(options: Readonly<Record<string, unknown>>, exists: (id: string) => boolean): Readonly<Record<string, unknown>> {
  const resume = options.resume;
  if (typeof resume !== "string" || resume === "" || exists(resume)) return options;
  const { resume: _gone, resumeCwd: _cwd, resume_cwd: _cwd2, ...rest } = options;
  return rest;
}

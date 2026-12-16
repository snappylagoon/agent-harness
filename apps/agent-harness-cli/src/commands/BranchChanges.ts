import { flag } from "../Command";
import type { Command } from "../Command";
import { orNone, renderTable } from "../Format";

// What the branch of each repo of a session's task folder changed since its recorded base (`sessions.branch_changes.*`).

const offLine = (off: { readonly off: string }): string => `no branch changes: ${off.off}`;

const MARK = { same: " ", removed: "-", added: "+" } as const;

const list: Command = {
  path: ["sessions", "branch-changes"],
  summary: "What the branch of each repo of the session's task folder changed since its base (files, lines added and removed)",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha sessions branch-changes ses_123"],
  async run(ctx) {
    const result = await ctx.client.sessions.branchChanges.list({ sessionId: ctx.args[0]! });
    ctx.print(result, () => {
      if ("off" in result) {
        return offLine(result);
      }
      const rows = result.repos.flatMap((repo) => repo.files.map((file) => [repo.repo, file.status, file.path, file.added ?? "-", file.removed ?? "-"]));
      const notes = result.repos.filter((repo) => repo.truncated).map((repo) => `${repo.repo}: ${repo.omitted} more file(s) not listed`);
      return [orNone(renderTable(["repo", "status", "path", "added", "removed"], rows), rows.length, "branch changes"), ...notes].join("\n");
    });
  },
};

const diff: Command = {
  path: ["sessions", "branch-changes", "diff"],
  summary: "The unified diff of one file of the branch against its base",
  usage: "<session-id> <path>",
  min: 2,
  max: 2,
  client: true,
  flags: [flag("repo", "string", "The repo worktree folder name", { value: "<repo>" })],
  examples: ["agha sessions branch-changes diff ses_123 src/a.ts", "agha sessions branch-changes diff ses_123 src/a.ts --repo api"],
  async run(ctx) {
    const repo = ctx.flags.string("repo");
    const result = await ctx.client.sessions.branchChanges.diff({ sessionId: ctx.args[0]!, path: ctx.args[1]!, ...(repo === undefined ? {} : { repo }) });
    ctx.print(result, () =>
      "off" in result
        ? offLine(result)
        : [
            `--- ${result.status} ${result.path}`,
            ...(result.binary ? ["(binary)"] : result.hunks.flatMap((hunk) => [hunk.header, ...hunk.lines.map((line) => `${MARK[line.kind]}${line.text}`)])),
            ...(result.truncated ? ["(cut at the size cap)"] : []),
          ].join("\n"),
    );
  },
};

export const BRANCH_CHANGES_COMMANDS: readonly Command[] = [list, diff];

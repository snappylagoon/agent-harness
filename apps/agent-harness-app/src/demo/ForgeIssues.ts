import type { Script } from "@agent-harness/client-sdk/testing";
import { fail } from "@agent-harness/client-sdk/testing";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { ProviderId } from "@agent-harness/core/Projects";

import type { DemoContext } from "./Context";
import type { Target } from "./PullRequests";
import { repoGuard } from "./PullRequests";

export const IssueState = { Open: "open", Closed: "closed", All: "all" } as const;
type IssueState = (typeof IssueState)[keyof typeof IssueState];
export const IssueSort = { Updated: "updated", Created: "created", Comments: "comments" } as const;
type IssueSort = (typeof IssueSort)[keyof typeof IssueSort];

type Comment = { id: string; author: string; isBot: boolean; body: string; createdAt: string; avatarUrl?: string; url?: string };
type Issue = { number: number; title: string; state: Exclude<IssueState, "all">; author: string; assignees: string[]; labels: string[]; milestone?: string; createdAt: string; updatedAt: string; body: string; comments: Comment[] };

/** The demo tracker: the `source` of every answer. */
export const DEMO_ISSUES_SOURCE = { provider: ProviderId.Github, host: "github.example", project: "demo/app" } as const;
export const DEMO_ISSUES_PAGE_SIZE = 25;
export const DEMO_ISSUE_COMMENTS_PAGE_SIZE = 3;
/** The issues the demo pull request links to (`linkedIssues` of `demo/PullRequests.ts`) exist here. */
export const DEMO_PR_LINKED_ISSUES = [41, 37] as const;
/** The three issues with comments (a dependabot style bot, a CI bot, a stale bot). */
export const DEMO_ISSUES_WITH_COMMENTS = [1507, 1512, 1519] as const;

/** Local copy of `GITHUB_CAPABILITIES` (`@agent-harness/plugin-projects`): the app imports nothing of the host packages. Keep it equal. */
const CAPABILITIES = { checks: true, reviewThreads: true, stack: false, resolveThread: true, issueSearch: true, issueComment: false, issueTransition: false, labels: true, milestones: true } as const;

const PEOPLE = ["reviewer-ana", "reviewer-ben", "demo-dev", "carla-ops", "eli-ux"] as const;
const [ANA, BEN, DEV, CARLA, ELI] = PEOPLE;
const day = (offset: number, hour = 9): string => new Date(Date.UTC(2026, 10, 20 + offset, hour)).toISOString().replace(".000Z", "Z");
const issueUrl = (number: number): string => `https://${DEMO_ISSUES_SOURCE.host}/${DEMO_ISSUES_SOURCE.project}/issues/${number}`;

const LONG_BODY = `## Summary

Searching a large project freezes the UI for a few seconds.

## Steps to reproduce

1. Open a project with more than 10 000 files.
2. Type a query in the search box.
3. Watch the main thread.

## Expected

The list updates while you type.

## Actual

\`\`\`text
Long task: 3 412 ms (search/index.ts:88)
\`\`\`

| Files | Time |
|---|---|
| 1 000 | 120 ms |
| 10 000 | 3.4 s |

> The cost looks quadratic in the number of files.

Notes:

- [x] Reproduced on Windows
- [ ] Reproduced on macOS
- See also the [design note](https://github.example/demo/app/wiki/search)
`;

// number, title, state, author, assignees, labels, milestone, created day, updated day, body
type Seed = [number, string, Exclude<IssueState, "all">, string, string[], string[], string | undefined, number, number, string];
const SEEDS: Seed[] = [
  [37, "Search returns stale results after a rename", "open", ANA, [DEV], ["bug"], "v1.4", 1, 22, "After a rename the old name still matches until a restart."],
  [41, "Add a search feature to the sidebar", "open", BEN, [DEV, ANA], ["enhancement", "ui"], "v1.4", 2, 23, "People want to find a session by words from the chat."],
  [1500, "Typo in the install guide", "closed", ELI, [], ["docs", "good first issue"], undefined, 3, 8, "The guide says `instal`."],
  [1501, "Window flickers when the sidebar resizes", "open", ELI, [], ["bug", "ui"], undefined, 4, 20, "Drag the edge fast: the chat area flashes white."],
  [1502, "Export a session as Markdown", "open", BEN, [CARLA], ["enhancement"], "v1.5", 5, 18, "A single file with the turns, tool calls and costs."],
  [1503, "Slow start with 500 sessions", "open", CARLA, [DEV], ["perf", "bug"], "v1.4", 5, 21, "Cold start takes 6 s. The session list loads every title."],
  [1504, "Document the keyboard shortcuts", "closed", ANA, [ELI], ["docs"], undefined, 6, 12, "Add a page with every chord."],
  [1505, "Dark theme contrast on the PR tab", "open", ELI, [ELI], ["ui", "bug", "accessibility"], "v1.4", 7, 19, "The BOT badge fails the contrast check."],
  [1506, "Add a retry button to failed tool calls", "open", BEN, [], ["enhancement", "good first issue"], undefined, 8, 16, "A failed tool row should offer Retry."],
  [1507, "CI: shard 7 is flaky", "open", CARLA, [CARLA, DEV], ["tests", "ci"], undefined, 8, 24, "Shard 7 fails one run in ten with a timeout in the terminal tests."],
  [1508, "Update the bundled model prices", "closed", DEV, [DEV], ["chore"], undefined, 9, 14, "The price table is two weeks old."],
  [1509, "Memory view crashes on an empty note", "closed", ANA, [BEN], ["bug"], "v1.3", 9, 13, "Open a note with no text: the view throws."],
  [1510, "Support drag and drop of folders", "open", ELI, [], ["enhancement", "ui"], "v1.5", 10, 17, "Drop a folder on the window to add it to the project."],
  [1511, "Reduce the bundle size of the viewer", "open", DEV, [], ["perf"], "v1.5", 10, 15, "CodeMirror languages should load on demand."],
  [1512, "Search is slow in large projects", "open", BEN, [DEV, BEN, ANA], ["perf", "bug", "enhancement"], "v1.4", 11, 25, LONG_BODY],
  [1513, "Bump the vite dependency", "closed", CARLA, [], ["dependencies"], undefined, 11, 12, "A new minor version is out."],
  [1514, "Add an option to hide dot files", "closed", ELI, [ANA], ["enhancement", "ui"], "v1.3", 12, 15, "The file tree should hide dot files by default."],
  [1515, "Clarify the approval prompt text", "open", ANA, [], ["docs", "ui", "good first issue"], undefined, 12, 14, "The prompt does not say which folder is written."],
  [1516, "Crash when a repo folder is deleted", "open", DEV, [BEN], ["bug"], "v1.4", 13, 22, "Delete the folder while the Git tab is open: unhandled error."],
  [1517, "Show the cost of a branch", "open", CARLA, [], ["enhancement"], "v1.5", 13, 16, "Sum the cost of the turns of a branch."],
  [1518, "Link checker for the docs", "closed", ANA, [CARLA], ["docs", "tests"], undefined, 14, 18, "Run a link check in CI."],
  [1519, "Terminal output drops lines under load", "open", BEN, [DEV], ["bug", "perf"], "v1.4", 14, 24, "A command that prints 100 000 lines loses some of them in the pane.\n\nSteps: run `seq 1 100000` in a terminal pane and count the lines."],
  [1520, "Offer a compact feed layout", "open", ELI, [], ["enhancement", "ui"], undefined, 15, 17, "Less padding for people with small screens."],
  [1521, "Security: restrict file reads to granted folders", "closed", DEV, [DEV, CARLA], ["security", "bug"], "v1.3", 15, 19, "A path with `..` must not leave the granted folder."],
  [1522, "Rename Workspaces to Worktrees in the UI", "closed", ANA, [ELI], ["docs", "ui"], "v1.3", 16, 20, "One word for one thing."],
  [1523, "Add a progress bar to the import", "open", BEN, [], ["enhancement", "good first issue"], undefined, 17, 21, "Import shows no progress for large files."],
  [1524, "Tests for the layout reducer", "open", CARLA, [ANA], ["tests", "good first issue"], undefined, 18, 23, "Add a transition table for the dock."],
  [1525, "Memory leak in the trace viewer", "open", DEV, [], ["bug", "perf", "security"], "v1.4", 19, 25, "Memory grows by 20 MB per opened trace and never drops."],
];

const aComment = (issue: number, index: number, author: string, body: string, createdDay: number, isBot = false): Comment => ({
  id: `ic-${issue}-${index}`,
  author,
  isBot,
  body,
  createdAt: day(createdDay, 10 + index),
  url: `${issueUrl(issue)}#issuecomment-${issue}${index}`,
  ...(isBot ? { avatarUrl: `https://avatars.example/${author}.png` } : {}),
});

const COMMENTS: Record<number, Comment[]> = {
  1503: [aComment(1503, 1, DEV, "I can reproduce this. Profile attached in the PR.", 21)],
  1509: [aComment(1509, 1, BEN, "Fixed in #1514.", 12), aComment(1509, 2, ANA, "Confirmed, thanks.", 13)],
  1507: [
    aComment(1507, 1, "ci-bot", "Run 4821 failed: `terminal / shard 7` timed out after 60 s.", 9, true),
    aComment(1507, 2, CARLA, "Same test as last week. I think the pty open races with the first write.", 10),
    aComment(1507, 3, DEV, "Can we add a retry for the open? I will try a fix.", 11),
    aComment(1507, 4, "ci-bot", "Run 4890 failed: `terminal / shard 7` timed out after 60 s.", 20, true),
  ],
  1512: [
    aComment(1512, 1, "dependabot[bot]", "Bumps `fuse.js` from 6.6.2 to 7.0.0.\n\n<details><summary>Release notes</summary>\n\n- Faster index build\n\n</details>", 12, true),
    aComment(1512, 2, ANA, "The index is rebuilt on every keystroke. Cache it per project.", 13),
    aComment(1512, 3, BEN, "Agreed. A worker would also keep the UI free:\n\n```ts\nconst index = await buildIndex(files);\n```", 14),
    aComment(1512, 4, DEV, "I started on a worker. Draft PR soon.", 18),
    aComment(1512, 5, "ci-bot", "Benchmark: 10 000 files, p95 3 412 ms (limit 500 ms).", 22, true),
    aComment(1512, 6, ANA, "Thanks. Moving this to v1.4.", 24),
  ],
  1519: [
    aComment(1519, 1, BEN, "Seen on Windows only so far.", 15),
    aComment(1519, 2, CARLA, "It drops lines when the pane is hidden. The buffer cap is 10 000 lines.", 16),
    aComment(1519, 3, "stale[bot]", "This issue has had no activity for 30 days. It will close in 7 days unless there is an update.", 17, true),
    aComment(1519, 4, DEV, "Still open: please keep it.", 18),
    aComment(1519, 5, "stale[bot]", "The stale label was removed.", 18, true),
    aComment(1519, 6, "dependabot[bot]", "Bumps `xterm` from 5.3.0 to 5.5.0.", 20, true),
    aComment(1519, 7, BEN, "The bump did not change it.", 24),
  ],
};

const ISSUES: Issue[] = SEEDS.map(([number, title, state, author, assignees, labels, milestone, created, updated, body]) => ({
  number, title, state, author, assignees, labels, ...(milestone === undefined ? {} : { milestone }), createdAt: day(created), updatedAt: day(updated), body, comments: COMMENTS[number] ?? [],
}));

const summaryOf = (issue: Issue) => ({
  ref: { provider: ProviderId.Github, id: String(issue.number), key: `#${issue.number}` },
  title: issue.title,
  url: issueUrl(issue.number),
  state: issue.state,
  author: issue.author,
  assignees: issue.assignees,
  labels: issue.labels,
  commentCount: issue.comments.length,
  updatedAt: issue.updatedAt,
});
const detailOf = (issue: Issue) => ({ ...summaryOf(issue), body: issue.body, createdAt: issue.createdAt, ...(issue.milestone === undefined ? {} : { milestone: issue.milestone }) });

const encodeCursor = (offset: number): string => btoa(String(offset));
const decodeCursor = (cursor: string | undefined): number => {
  if (cursor === undefined) return 0;
  let offset = Number.NaN;
  try { offset = Number(atob(cursor)); } catch { /* an invalid cursor is refused below */ }
  if (!Number.isInteger(offset) || offset < 0) throw fail(AiErrorCode.InvalidInput, "invalid cursor");
  return offset;
};

const SORTS: Record<IssueSort, (a: Issue, b: Issue) => number> = {
  [IssueSort.Updated]: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  [IssueSort.Created]: (a, b) => b.createdAt.localeCompare(a.createdAt),
  [IssueSort.Comments]: (a, b) => b.comments.length - a.comments.length || b.updatedAt.localeCompare(a.updatedAt),
};

type ListParams = { target: Target; repo: string; query?: string; state?: IssueState; assignee?: string; labels?: string[]; author?: string; sort?: IssueSort; cursor?: string; limit?: number };

/** The issues of the demo: a fixed, read-only tracker of 28 issues (open and closed, labels, assignees, milestones, three with comments incl. bots). The demo pull request links to #41 and #37. */
export function createForgeIssues(context: DemoContext): Script {
  const { repoOf, noForge } = repoGuard(context);
  const unavailable = { status: "unavailable", reason: "no_remote", detail: "this repo has no remote" } as const;
  const issueOf = (ref: { id: string }): Issue => {
    const found = ISSUES.find((one) => String(one.number) === ref.id);
    if (found === undefined) throw fail(AiErrorCode.InvalidInput, "issue not found");
    return found;
  };

  return {
    "git.issues.list": (params) => {
      const p = params as ListParams;
      repoOf(p.target, p.repo);
      if (noForge(p.repo)) return unavailable;
      const state = p.state ?? IssueState.Open;
      const text = p.query?.trim().toLowerCase() ?? "";
      const matches = ISSUES.filter((one) =>
        (state === IssueState.All || one.state === state) &&
        (p.assignee === undefined || one.assignees.includes(p.assignee)) &&
        (p.author === undefined || one.author === p.author) &&
        (p.labels ?? []).every((label) => one.labels.includes(label)) &&
        (text === "" || one.title.toLowerCase().includes(text) || one.body.toLowerCase().includes(text)),
      ).sort(SORTS[p.sort ?? IssueSort.Updated]);
      const offset = decodeCursor(p.cursor);
      const end = offset + (p.limit ?? DEMO_ISSUES_PAGE_SIZE);
      return {
        status: "ok",
        items: matches.slice(offset, end).map(summaryOf),
        ...(end < matches.length ? { nextCursor: encodeCursor(end) } : {}),
        total: matches.length,
        capabilities: CAPABILITIES,
        source: DEMO_ISSUES_SOURCE,
      };
    },
    "git.issues.get": (params) => {
      const { target, repo, ref } = params as { target: Target; repo: string; ref: { id: string } };
      repoOf(target, repo);
      return detailOf(issueOf(ref));
    },
    "git.issues.comments": (params) => {
      const { target, repo, ref, cursor } = params as { target: Target; repo: string; ref: { id: string }; cursor?: string };
      repoOf(target, repo);
      const all = issueOf(ref).comments;
      const offset = decodeCursor(cursor);
      const end = offset + DEMO_ISSUE_COMMENTS_PAGE_SIZE;
      return { items: all.slice(offset, end), ...(end < all.length ? { nextCursor: encodeCursor(end) } : {}) };
    },
  };
}

import type { Script } from "@agent-harness/client-sdk/testing";
import { fail } from "@agent-harness/client-sdk/testing";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { ProviderId } from "@agent-harness/core/Projects";
import { EventType } from "@agent-harness/event-bus";

import type { DemoContext } from "./Context";

export type Target = { sessionId: string } | { projectId: string; workspace?: string };
type Reaction = { content: string; count: number };
type Comment = { id: string; author: string; avatarUrl?: string; isBot: boolean; body: string; createdAt: string; updatedAt: string; url?: string; reactions: Reaction[] };
type Thread = { id: string; kind: "review" | "issue"; isResolved: boolean; isOutdated: boolean; path?: string; line?: number; comments: Comment[] };
type Check = { id: string; name: string; status: "queued" | "in_progress" | "completed"; conclusion: string | null; durationMs?: number; completedAt?: string; detailsUrl?: string; appName?: string };
type Pr = { number: number; title: string; body: string; state: "OPEN" | "DRAFT" | "MERGED" | "CLOSED"; headRef: string; baseRef: string; behind: boolean; checks: Check[]; threads: Thread[] };

/** A repo folder whose name ends with this suffix (a demo git folder must end with `repo`) has no remote: `git.pr.current` answers `unavailable`. */
export const DEMO_NO_FORGE_SUFFIX = "-noforge-repo";
/** A repo folder whose name ends with this suffix (a demo git folder must end with `repo`) has no pull request yet: `git.pr.current` answers `none` and `git.pr.create` opens one. */
export const DEMO_NO_PR_SUFFIX = "-nopr-repo";
export const DEMO_PR_NUMBER = 1562;
export const DEMO_PR_CHECK_COUNT = 35;
const AUTHOR = "demo-dev";
const NOW = "2026-12-21T10:00:00Z";

const comment = (id: string, author: string, body: string, extra: Partial<Comment> = {}): Comment => ({ id, author, isBot: false, body, createdAt: NOW, updatedAt: NOW, url: `https://github.example/demo/app/pull/${DEMO_PR_NUMBER}#${id}`, reactions: [], ...extra });

const demoChecks = (): Check[] => {
  const checks: Check[] = [];
  for (let index = 1; index <= DEMO_PR_CHECK_COUNT; index += 1) {
    const name = index <= 12 ? `unit / shard ${index}` : index <= 24 ? `e2e / browser ${index - 12}` : `lint / package ${index - 24}`;
    const base: Check = { id: `check-${index}`, name, status: "completed", conclusion: "success", durationMs: 20_000 + index * 3_100, completedAt: NOW, detailsUrl: `https://ci.example/demo/run/${index}`, appName: "GitHub Actions" };
    if (index === 7 || index === 19) checks.push({ ...base, conclusion: "failure" });
    else if (index === 30) {
      const { conclusion: _conclusion, completedAt: _completedAt, ...rest } = base;
      checks.push({ ...rest, status: "in_progress", conclusion: null });
    } else checks.push(base);
  }
  return checks;
};

const demoThreads = (): Thread[] => [
  { id: "thread-1", kind: "review", isResolved: false, isOutdated: false, path: "src/index.ts", line: 12, comments: [
    comment("rc-1", "reviewer-ana", "Can this guard the empty list first? It throws on a new project.", { avatarUrl: "https://avatars.example/ana.png", reactions: [{ content: "+1", count: 2 }] }),
    comment("rc-2", AUTHOR, "Good catch, I will add the guard."),
  ] },
  { id: "thread-2", kind: "review", isResolved: true, isOutdated: false, path: "src/Feature.ts", line: 4, comments: [comment("rc-3", "reviewer-ben", "Please name this `searchFeature`.", { reactions: [{ content: "heart", count: 1 }] })] },
  { id: "thread-3", kind: "review", isResolved: false, isOutdated: true, path: "README.md", line: 20, comments: [comment("rc-4", "reviewer-ana", "This paragraph moved in the last commit.")] },
  { id: "thread-4", kind: "issue", isResolved: false, isOutdated: false, comments: [
    comment("ic-1", "coverage-bot", "Coverage is 91.2% (-0.4%).", { isBot: true, avatarUrl: "https://avatars.example/bot.png" }),
  ] },
  { id: "thread-5", kind: "issue", isResolved: false, isOutdated: false, comments: [comment("ic-2", "reviewer-ben", "Looks good overall. Waiting for CI.", { reactions: [{ content: "rocket", count: 1 }] })] },
];

const demoPr = (branch: string): Pr => ({ number: DEMO_PR_NUMBER, title: "Add the search feature", body: "Closes #41 and #37.", state: "OPEN", headRef: branch, baseRef: "main", behind: true, checks: demoChecks(), threads: demoThreads() });

const countsOf = (pr: Pr) => {
  const comments = pr.threads.flatMap((thread) => thread.comments);
  const bots = comments.filter((one) => one.isBot).length;
  return {
    passing: pr.checks.filter((one) => one.conclusion === "success").length,
    failing: pr.checks.filter((one) => one.conclusion === "failure").length,
    pending: pr.checks.filter((one) => one.status !== "completed").length,
    unresolvedThreads: pr.threads.filter((one) => !one.isResolved && one.kind === "review").length,
    totalComments: comments.length,
    humanComments: comments.length - bots,
    botComments: bots,
  };
};

const wirePr = (pr: Pr, slim = false) => ({
  number: pr.number,
  title: pr.title,
  url: `https://github.example/demo/app/pull/${pr.number}`,
  state: pr.state,
  author: AUTHOR,
  headRef: pr.headRef,
  baseRef: pr.baseRef,
  updatedAt: NOW,
  linkedIssues: [41, 37].map((number) => ({ number, url: `https://github.example/demo/app/issues/${number}` })),
  mergeable: "MERGEABLE",
  mergeStateStatus: pr.state === "DRAFT" ? "DRAFT" : pr.behind ? "BEHIND" : "CLEAN",
  reviewDecision: pr.threads.some((one) => !one.isResolved && one.kind === "review") ? "CHANGES_REQUESTED" : null,
  counts: slim ? { ...countsOf(pr), unresolvedThreads: 0, totalComments: 0, humanComments: 0, botComments: 0 } : countsOf(pr),
});

/** The stack of the demo: #1788 has four pull requests and the demo pull request is the 2nd. */
export const DEMO_STACK_KEY = "1788";
const demoStack = (pr: Pr) => {
  const member = (number: number, title: string, state: Pr["state"], headRef: string, baseRef: string) => ({ number, title, url: `https://github.example/demo/app/pull/${number}`, state, headRef, baseRef, isCurrent: number === pr.number });
  return {
    key: DEMO_STACK_KEY,
    members: [
      member(1788, "Add the search index", "MERGED", "stack/index", "main"),
      member(pr.number, pr.title, pr.state, pr.headRef, "stack/index"),
      member(1790, "Add the search filters", "OPEN", "stack/filters", pr.headRef),
      member(1791, "Add the search shortcuts", "OPEN", "stack/filters-2", "stack/filters"),
    ],
    position: 2,
    size: 4,
  };
};

/** The repo and forge checks the forge demos share (pull requests, issues): the repo must be a folder of the target; a no-forge folder has no remote. */
export function repoGuard(context: DemoContext) {
  const reposOf = (target: Target): { path: string; branch: string | null }[] =>
    "sessionId" in target ? (context.gitReposOf?.(target.sessionId) ?? []) : (context.projectGitReposOf?.(target.projectId, target.workspace) ?? []);
  const repoOf = (target: Target, path: string) => {
    const repo = reposOf(target).find((one) => one.path === path);
    if (repo === undefined) throw fail(AiErrorCode.InvalidInput, "repo is not a folder of this target");
    return repo;
  };
  const endsWith = (path: string, suffix: string): boolean => path.replace(/[\\/]+$/, "").endsWith(suffix);
  const noForge = (path: string): boolean => endsWith(path, DEMO_NO_FORGE_SUFFIX);
  return { repoOf, endsWith, noForge };
}

/** The pull requests of the demo: one stateful in-memory pull request per repo folder, so the PR tab can be driven end to end. */
export function createPullRequests(context: DemoContext): Script {
  const prs = new Map<string, Pr>();
  const { repoOf, endsWith, noForge } = repoGuard(context);
  const prOf = (target: Target, path: string, number: number): Pr => {
    repoOf(target, path);
    const pr = prs.get(path);
    if (pr === undefined || pr.number !== number) throw fail(AiErrorCode.InvalidInput, "no such pull request");
    return pr;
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
  /** The watches of the demo: one per repo folder and number, with the clients that hold it and its revision. */
  const watches = new Map<string, { clients: Set<string>; revision: number }>();
  const watchKey = (repo: string, number: number): string => `${repo}\u0000${number}`;
  /** A watched pull request changed (a check completed, a comment arrived): the revision rises and forge.pr_changed is published. */
  const changed = (target: Target, repo: string, number: number): void => {
    const watch = watches.get(watchKey(repo, number));
    if (watch === undefined || watch.clients.size === 0) return;
    watch.revision += 1;
    context.publish?.(EventType.ForgePrChanged, "sessionId" in target ? target.sessionId : target.projectId, { repo, provider: ProviderId.Github, number, revision: watch.revision });
  };
  const ensure = (path: string, branch: string | null): Pr | undefined => {
    if (!prs.has(path) && !endsWith(path, DEMO_NO_PR_SUFFIX)) prs.set(path, demoPr(branch === null || branch === "main" ? "feature/search" : branch));
    return prs.get(path);
  };

  return {
    "git.pr.current": (params) => {
      const { target, repo } = params as { target: Target; repo: string };
      const found = repoOf(target, repo);
      if (noForge(repo)) return { status: "unavailable", reason: "no_remote", detail: "this repo has no remote" };
      const pr = ensure(repo, found.branch);
      if (pr === undefined) return { status: "none", branch: found.branch ?? "HEAD", defaultBranch: "main", remote: "origin" };
      return { status: "ok", pr: wirePr(pr, true) };
    },
    "git.pr.detail": (params) => {
      const { target, repo, prNumber } = params as { target: Target; repo: string; prNumber: number };
      const pr = prOf(target, repo, prNumber);
      return { pr: wirePr(pr), checks: pr.checks, threads: pr.threads, stack: demoStack(pr) };
    },
    "git.pr.watch": (params) => {
      const { target, repo, prNumber, clientId } = params as { target: Target; repo: string; prNumber: number; clientId: string };
      prOf(target, repo, prNumber);
      const watch = watches.get(watchKey(repo, prNumber)) ?? { clients: new Set<string>(), revision: 1 };
      watch.clients.add(clientId);
      watches.set(watchKey(repo, prNumber), watch);
      return { ok: true, revision: watch.revision };
    },
    "git.pr.unwatch": (params) => {
      const { target, repo, prNumber, clientId } = params as { target: Target; repo: string; prNumber: number; clientId: string };
      prOf(target, repo, prNumber);
      watches.get(watchKey(repo, prNumber))?.clients.delete(clientId);
      return { ok: true };
    },
    "git.pr.checks": (params) => {
      const { target, repo, prNumber } = params as { target: Target; repo: string; prNumber: number };
      return { checks: prOf(target, repo, prNumber).checks };
    },
    "git.pr.comments": (params) => {
      const { target, repo, prNumber } = params as { target: Target; repo: string; prNumber: number };
      return { threads: prOf(target, repo, prNumber).threads };
    },
    "git.pr.create": (params) => {
      const { target, repo, title, body, base, draft } = params as { target: Target; repo: string; title: string; body: string; base?: string; draft?: boolean };
      const found = repoOf(target, repo);
      refuseDuringTurn(target);
      if (prs.has(repo) || !endsWith(repo, DEMO_NO_PR_SUFFIX)) throw fail(AiErrorCode.GitFailed, "a pull request already exists for this branch");
      const pr: Pr = { ...demoPr(found.branch === null || found.branch === "main" ? "feature/search" : found.branch), title, body, baseRef: base ?? "main", state: draft === true ? "DRAFT" : "OPEN", behind: false, checks: [], threads: [] };
      prs.set(repo, pr);
      announce(target, repo);
      return wirePr(pr);
    },
    "git.pr.update_branch": (params) => {
      const { target, repo, prNumber } = params as { target: Target; repo: string; prNumber: number };
      refuseDuringTurn(target);
      prOf(target, repo, prNumber).behind = false;
      announce(target, repo);
      return { ok: true };
    },
    "git.pr.merge": (params) => {
      const { target, repo, prNumber } = params as { target: Target; repo: string; prNumber: number; method: string };
      refuseDuringTurn(target);
      const pr = prOf(target, repo, prNumber);
      if (pr.state === "MERGED" || pr.state === "CLOSED") throw fail(AiErrorCode.GitFailed, "the pull request is not open");
      pr.state = "MERGED";
      announce(target, repo);
      changed(target, repo, prNumber);
      return { ok: true };
    },
    "git.pr.comment": (params) => {
      const { target, repo, prNumber, body, replyToThreadId } = params as { target: Target; repo: string; prNumber: number; body: string; replyToThreadId?: string };
      refuseDuringTurn(target);
      const pr = prOf(target, repo, prNumber);
      const added = comment(`c-${Date.now()}-${pr.threads.length}`, AUTHOR, body);
      if (replyToThreadId === undefined) pr.threads.push({ id: `thread-${pr.threads.length + 1}-new`, kind: "issue", isResolved: false, isOutdated: false, comments: [added] });
      else {
        const thread = pr.threads.find((one) => one.id === replyToThreadId);
        if (thread === undefined) throw fail(AiErrorCode.InvalidInput, "no such review thread");
        thread.comments.push(added);
      }
      changed(target, repo, prNumber);
      return { ok: true };
    },
    "git.pr.resolve_thread": (params) => {
      const { target, repo, prNumber, threadId, resolved } = params as { target: Target; repo: string; prNumber: number; threadId: string; resolved: boolean };
      refuseDuringTurn(target);
      const thread = prOf(target, repo, prNumber).threads.find((one) => one.id === threadId);
      if (thread === undefined) throw fail(AiErrorCode.InvalidInput, "no such review thread");
      thread.isResolved = resolved;
      return { ok: true };
    },
  };
}

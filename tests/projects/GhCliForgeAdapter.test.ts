import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { ForgeError, ForgeErrorCode } from "@agent-harness/plugin-projects/ForgeAdapter";
import { GhCliForgeAdapter, ghCandidates, killProcessTree, locateGh, REPLY_MUTATION, RESOLVE_MUTATION, UNRESOLVE_MUTATION } from "@agent-harness/plugin-projects/GhCliForgeAdapter";
import type { GhRunner, IGhRunOptions, IGhRunResult } from "@agent-harness/plugin-projects/GhCliForgeAdapter";
import { GitClass, GitPriority, GitScheduler } from "@agent-harness/plugin-projects/GitScheduler";
import { remoteOf } from "@agent-harness/plugin-projects/Remotes";

import { fixture, withNextPage } from "./helpers/Fixtures";

const GH = join("/bin", "gh");
const github = [remoteOf("origin", "git@github.com:acme/app.git")];

interface ICall {
  readonly exe: string;
  readonly args: readonly string[];
  readonly options: IGhRunOptions;
}

type Reply = Partial<IGhRunResult> | ((args: readonly string[]) => Partial<IGhRunResult>);

/** A runner that answers by the first two gh arguments (`pr view`, `api graphql`, ...). */
function harness(replies: Record<string, Reply> = {}, extra: { remotes?: ReturnType<typeof remoteOf>[]; exists?: (p: string) => boolean; gitCalls?: string[][]; gitFails?: RegExp } = {}) {
  const calls: ICall[] = [];
  const run: GhRunner = async (exe, args, options) => {
    calls.push({ exe, args, options });
    const reply = replies[args.slice(0, 2).join(" ")] ?? {};
    const part = typeof reply === "function" ? reply(args) : reply;
    return { code: 0, stdout: "", stderr: "", ...part };
  };
  const gitCalls = extra.gitCalls ?? [];
  const adapter = new GhCliForgeAdapter({
    run,
    git: (args) => {
      gitCalls.push([...args]);
      if (extra.gitFails?.test(args.join(" "))) throw new Error("git said no");
      return args[0] === "symbolic-ref" ? "feature/x\n" : "origin/feature/x\n";
    },
    remotes: () => extra.remotes ?? github,
    env: () => ({ Path: "/bin", GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" }),
    exists: extra.exists ?? ((p) => p === GH),
    platform: "linux",
  });
  return { adapter, calls, gitCalls };
}

const VIEW = fixture("pr-view-rollup.json");
const DETAIL = fixture("pr-detail.json");
const PAGE2 = fixture("pr-threads-page2.json");

describe("currentPr", () => {
  test("ok: maps the pull request; check counts come from the rollup of the same call", async () => {
    const { adapter, calls } = harness({ "pr view": { stdout: VIEW } });
    const current = await adapter.currentPr("/repo");
    expect(current).toMatchObject({
      status: "ok",
      pr: {
        number: 7,
        state: "OPEN",
        author: "ana",
        headRef: "feature/x",
        baseRef: "main",
        linkedIssues: [{ number: 3, url: "https://github.com/acme/app/issues/3" }],
        mergeable: "MERGEABLE",
        mergeStateStatus: "CLEAN",
        reviewDecision: "APPROVED",
        counts: { passing: 2, failing: 1, pending: 2, unresolvedThreads: 0, totalComments: 0, humanComments: 0, botComments: 0 },
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(["pr", "view", "feature/x", "--repo", "acme/app", "--json", expect.stringContaining("statusCheckRollup")]);
  });

  test("a draft open pull request has state DRAFT and merge state DRAFT", async () => {
    const draft = JSON.stringify({ ...JSON.parse(VIEW), isDraft: true, mergeStateStatus: "BLOCKED" });
    const { adapter } = harness({ "pr view": { stdout: draft } });
    expect(await adapter.currentPr("/repo")).toMatchObject({ status: "ok", pr: { state: "DRAFT", mergeStateStatus: "DRAFT" } });
  });

  test("none: no pull request for the branch, with the default branch", async () => {
    const { adapter } = harness({ "pr view": { code: 1, stderr: 'no pull requests found for branch "feature/x"' }, "repo view": { stdout: '{"defaultBranchRef":{"name":"main"}}' } });
    expect(await adapter.currentPr("/repo")).toEqual({ status: "none", branch: "feature/x", defaultBranch: "main", remote: "origin" });
  });

  test("none: when gh repo view fails, the default branch comes from the remote HEAD ref", async () => {
    const calls: string[][] = [];
    const run: GhRunner = async (_exe, args) => (args[0] === "pr"
      ? { code: 1, stdout: "", stderr: 'no pull requests found for branch "feature/x"' }
      : { code: 1, stdout: "", stderr: "boom" });
    const adapter = new GhCliForgeAdapter({
      run,
      git: (args) => {
        calls.push([...args]);
        return args.includes("refs/remotes/origin/HEAD") ? "origin/trunk\n" : "feature/x\n";
      },
      remotes: () => github,
      env: () => ({ Path: "/bin" }),
      exists: (p) => p === GH,
      platform: "linux",
    });
    expect(await adapter.currentPr("/repo")).toMatchObject({ status: "none", defaultBranch: "trunk" });
    expect(calls.some((c) => c.includes("refs/remotes/origin/HEAD"))).toBe(true);
  });

  test("unreadable pull request JSON is a typed error, not a crash", async () => {
    const { adapter } = harness({ "pr view": { stdout: "{not json" } });
    await expect(adapter.currentPr("/repo")).rejects.toMatchObject({ code: ForgeErrorCode.BadOutput });
  });

});

describe("unavailable", () => {
  test.each<[name: string, extra: Parameters<typeof harness>[1], replies: Record<string, Reply>, reason: string]>([
    ["no remote", { remotes: [] }, {}, "no_remote"],
    ["gitlab remote", { remotes: [remoteOf("origin", "git@gitlab.com:acme/app.git")] }, {}, "unsupported_forge"],
    ["unknown host", { remotes: [remoteOf("origin", "https://git.example.org/acme/app.git")] }, {}, "unsupported_forge"],
    ["gh not installed", { exists: () => false }, {}, "cli_missing"],
    ["gh not logged in", {}, { "pr view": { code: 4, stderr: "To get started with GitHub CLI, please run:  gh auth login" } }, "auth_required"],
    ["gh bad token", {}, { "pr view": { code: 1, stderr: "HTTP 401: Bad credentials" } }, "auth_required"],
  ])("%s", async (_name, extra, replies, reason) => {
    const { adapter, calls } = harness(replies, extra);
    const current = await adapter.currentPr("/repo");
    expect(current).toMatchObject({ status: "unavailable", reason });
    if (reason !== "auth_required") expect(calls).toHaveLength(0);
  });

  test("a timeout is a typed error, not unavailable", async () => {
    const { adapter } = harness({ "pr view": { code: null, timedOut: true } });
    await expect(adapter.currentPr("/repo")).rejects.toMatchObject({ code: ForgeErrorCode.TimedOut });
  });
});

describe("locateGh", () => {
  const env = { Path: ["/p1", "/p2"].join(":"), ProgramFiles: "/pf", LOCALAPPDATA: "/lad" };

  test("search order: PATH entries, Program Files, LocalAppData, homebrew, /usr/local", () => {
    expect(ghCandidates(env, "linux")).toEqual([join("/p1", "gh"), join("/p2", "gh"), join("/pf", "GitHub CLI", "gh.exe"), join("/lad", "Programs", "GitHub CLI", "gh.exe"), "/opt/homebrew/bin/gh", "/usr/local/bin/gh"]);
  });

  test.each<[found: string, index: number]>([
    [join("/p2", "gh"), 1],
    [join("/pf", "GitHub CLI", "gh.exe"), 2],
    [join("/lad", "Programs", "GitHub CLI", "gh.exe"), 3],
    ["/opt/homebrew/bin/gh", 4],
    ["/usr/local/bin/gh", 5],
  ])("%s is found when it is the only one", (path, index) => {
    expect(ghCandidates(env, "linux")[index]).toBe(path);
    expect(locateGh(env, (p) => p === path, "linux")).toBe(path);
  });

  test("the first existing candidate wins; none gives null", () => {
    expect(locateGh(env, () => true, "linux")).toBe(join("/p1", "gh"));
    expect(locateGh(env, () => false, "linux")).toBeNull();
  });

  test("windows PATH looks for gh.exe and splits on a semicolon", () => {
    expect(ghCandidates({ PATH: "C:\\a;C:\\b" }, "win32").slice(0, 2)).toEqual([join("C:\\a", "gh.exe"), join("C:\\b", "gh.exe")]);
  });
});

describe("detail", () => {
  test("one prDetail is exactly one gh call with the batched query", async () => {
    const { adapter, calls, gitCalls } = harness({ "api graphql": { stdout: DETAIL } });
    const detail = await adapter.prDetail("/repo", 7);
    expect(calls).toHaveLength(1);
    expect(gitCalls).toHaveLength(0);
    expect(calls[0]?.args).toEqual(expect.arrayContaining(["api", "graphql", "-f", "owner=acme", "-f", "name=app", "-F", "number=7"]));
    expect(calls[0]?.args.find((a) => a.startsWith("query="))).toContain("rateLimit");
    expect(calls[0]?.args.find((a) => a.startsWith("query="))).toContain("stackCandidates:pullRequests(first:100");
    expect(detail.pr.counts).toMatchObject({ passing: 2, failing: 1, pending: 1, unresolvedThreads: 1, totalComments: 4 });
    expect(detail.checks).toHaveLength(4);
    expect(detail.threads).toHaveLength(3);
  });

  test("the rate limit is exposed after a read", async () => {
    const { adapter } = harness({ "api graphql": { stdout: DETAIL } });
    expect(adapter.lastRateLimit).toBeNull();
    await adapter.prDetail("/repo", 7);
    expect(adapter.lastRateLimit).toEqual({ remaining: 4990, resetAt: "2026-12-24T12:00:00Z" });
  });

  test.each<[name: string, first: string, calls: number, threads: string[]]>([
    ["no next page: one call", DETAIL, 1, ["T1", "T2", "I1"]],
    ["a next page: a second call with the cursor, review threads stay before comments", withNextPage(DETAIL), 2, ["T1", "T2", "T3", "I1"]],
  ])("thread paging, %s", async (_name, first, count, ids) => {
    const { adapter, calls } = harness({ "api graphql": (args) => ({ stdout: args.some((a) => a.startsWith("cursor=")) ? PAGE2 : first }) });
    const detail = await adapter.prDetail("/repo", 7);
    expect(calls).toHaveLength(count);
    if (count === 2) expect(calls[1]?.args).toEqual(expect.arrayContaining(["-f", "cursor=Y1"]));
    expect(detail.threads.map((t) => t.id)).toEqual(ids);
    expect(detail.pr.counts.unresolvedThreads).toBe(count === 2 ? 2 : 1);
  });

  test.each<[name: string, replies: Record<string, Reply>, code: string]>([
    ["gh says it cannot resolve the pull request", { "api graphql": { code: 1, stdout: fixture("pr-detail-not-found.json"), stderr: "gh: Could not resolve to a PullRequest with the number of 999." } }, ForgeErrorCode.NotFound],
    ["a null pull request in a clean answer", { "api graphql": { stdout: fixture("pr-detail-not-found.json") } }, ForgeErrorCode.NotFound],
    ["unreadable body", { "api graphql": { stdout: "nope" } }, ForgeErrorCode.BadOutput],
    ["auth failure", { "api graphql": { code: 4, stderr: "gh auth login" } }, ForgeErrorCode.AuthRequired],
  ])("%s", async (_name, replies, code) => {
    const { adapter } = harness(replies);
    await expect(adapter.prDetail("/repo", 999)).rejects.toMatchObject({ code });
  });
});

describe("checks and comments are served from one detail read", () => {
  test("listChecks: status, conclusion, duration and links, in one call", async () => {
    const { adapter, calls } = harness({ "api graphql": { stdout: DETAIL } });
    const checks = await adapter.listChecks("/repo", 7);
    expect(calls).toHaveLength(1);
    expect(checks[0]).toEqual({ id: "CI:build", name: "build", status: "completed", conclusion: "success", durationMs: 90_000, completedAt: "2026-12-20T10:01:30Z", detailsUrl: "https://ci/1", appName: "CI" });
    expect(checks.slice(1).map((c) => [c.name, c.status, c.conclusion])).toEqual([["lint", "completed", "failure"], ["e2e", "in_progress", null], ["legacy/deploy", "completed", "success"]]);
  });

  test("listComments: review threads keep resolved state, location and reactions; issue comments become issue threads, in one call", async () => {
    const { adapter, calls } = harness({ "api graphql": { stdout: DETAIL } });
    const threads = await adapter.listComments("/repo", 7);
    expect(calls).toHaveLength(1);
    expect(threads.map((t) => [t.id, t.kind, t.isResolved, t.isOutdated, t.path, t.line, t.comments.length])).toEqual([
      ["T1", "review", false, false, "src/a.ts", 12, 2],
      ["T2", "review", true, true, "src/b.ts", undefined, 1],
      ["I1", "issue", false, false, undefined, undefined, 1],
    ]);
    expect(threads[0]?.comments[0]).toEqual({ id: "C1", author: "bob", avatarUrl: "https://a/bob", isBot: false, body: "fix this", createdAt: "c", updatedAt: "u", url: "https://x/C1", reactions: [{ content: "THUMBS_UP", count: 2 }] });
  });

  test.each<[id: string, isBot: boolean, author: string]>([
    ["C3", true, "copilot-pull-request-reviewer"],
    ["I1", true, "ci[bot]"],
    ["C1", false, "bob"],
  ])("%s: isBot %p, author %s", async (id, isBot, who) => {
    const { adapter } = harness({ "api graphql": { stdout: DETAIL } });
    const comment = (await adapter.listComments("/repo", 7)).flatMap((t) => t.comments).find((c) => c.id === id);
    expect([comment?.isBot, comment?.author]).toEqual([isBot, who]);
  });
});

describe("as a change request provider", () => {
  const repo = { host: "github.com", repo: "acme/app", dir: "/repo" };
  const signal = new AbortController().signal;

  test("current and detail use the checkout dir; detail is one call", async () => {
    const { adapter, calls } = harness({ "pr view": { stdout: VIEW }, "api graphql": { stdout: DETAIL } });
    expect(adapter.id).toBe("github");
    expect((await adapter.current(repo, signal)).status).toBe("ok");
    expect((await adapter.detail(repo, 7, signal)).pr.number).toBe(7);
    expect(calls.map((c) => c.options.cwd)).toEqual(["/repo", "/repo"]);
  });

  test("the repo path is the directory when no dir is given", async () => {
    const { adapter, calls } = harness({ "api graphql": { stdout: DETAIL } });
    await adapter.detail({ host: "github.com", repo: "/other" }, 7, signal);
    expect(calls[0]?.options.cwd).toBe("/other");
  });

  test.each<[name: string, call: (a: GhCliForgeAdapter) => Promise<unknown>, args: string[]]>([
    ["updateBranch", (a) => a.updateBranch(repo, 7, signal), ["pr", "update-branch", "7", "--repo", "acme/app"]],
    ["merge", (a) => a.merge(repo, { number: 7, method: "squash" }, signal), ["pr", "merge", "7", "--squash", "--repo", "acme/app"]],
    ["postComment", (a) => a.postComment(repo, { number: 7, body: "hi" }, signal), ["pr", "comment", "7", "--repo", "acme/app", "--body", "hi"]],
    ["resolveThread", (a) => a.resolveThread(repo, "T1", true, signal), ["api", "graphql", "-f", `query=${RESOLVE_MUTATION}`, "-f", "id=T1"]],
  ])("%s runs one write with the signal", async (_name, call, args) => {
    const { adapter, calls } = harness();
    await call(adapter);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(args);
    expect(calls[0]?.options.signal).toBe(signal);
  });
});

describe("writes", () => {
  test.each<[name: string, call: (a: GhCliForgeAdapter) => Promise<unknown>, args: string[]]>([
    ["update-branch", (a) => a.updateBranch("/repo", 7), ["pr", "update-branch", "7", "--repo", "acme/app"]],
    ["merge", (a) => a.mergePr("/repo", { number: 7, method: "merge" }), ["pr", "merge", "7", "--merge", "--repo", "acme/app"]],
    ["squash and delete branch", (a) => a.mergePr("/repo", { number: 7, method: "squash", deleteBranch: true }), ["pr", "merge", "7", "--squash", "--repo", "acme/app", "--delete-branch"]],
    ["rebase", (a) => a.mergePr("/repo", { number: 7, method: "rebase" }), ["pr", "merge", "7", "--rebase", "--repo", "acme/app"]],
    ["comment", (a) => a.postComment("/repo", { number: 7, body: "--hi; rm -rf" }), ["pr", "comment", "7", "--repo", "acme/app", "--body", "--hi; rm -rf"]],
  ])("%s", async (_name, call, args) => {
    const { adapter, calls } = harness();
    await call(adapter);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(args);
  });

  test.each<[resolved: boolean, mutation: string]>([
    [true, RESOLVE_MUTATION],
    [false, UNRESOLVE_MUTATION],
  ])("resolve_thread resolved=%p sends the matching mutation with the thread id", async (resolved, mutation) => {
    const { adapter, calls } = harness();
    await adapter.resolveThread("/repo", "T1", resolved);
    expect(calls[0]?.args).toEqual(["api", "graphql", "-f", `query=${mutation}`, "-f", "id=T1"]);
  });

  test("a reply to a thread uses the reply mutation", async () => {
    const { adapter, calls } = harness();
    await adapter.postComment("/repo", { number: 7, body: "ok", replyToThreadId: "T1" });
    expect(calls[0]?.args).toEqual(["api", "graphql", "-f", `query=${REPLY_MUTATION}`, "-f", "id=T1", "-f", "body=ok"]);
  });

  test("a failing write throws a typed error with the stderr", async () => {
    const { adapter } = harness({ "pr merge": { code: 1, stderr: "Pull request is not mergeable" } });
    await expect(adapter.mergePr("/repo", { number: 7, method: "merge" })).rejects.toMatchObject({ code: ForgeErrorCode.CliFailed, message: expect.stringContaining("not mergeable") });
  });

  test("GitHub Enterprise hosts get --hostname for graphql and a host-qualified --repo", async () => {
    const { adapter, calls } = harness({}, { remotes: [remoteOf("origin", "git@acme.ghe.com:org/app.git")] });
    await adapter.resolveThread("/repo", "T1", true);
    await adapter.updateBranch("/repo", 7);
    expect(calls[0]?.args.slice(0, 4)).toEqual(["api", "graphql", "--hostname", "acme.ghe.com"]);
    expect(calls[1]?.args).toEqual(["pr", "update-branch", "7", "--repo", "acme.ghe.com/org/app"]);
  });
});

describe("createPr", () => {
  const created = { "pr create": { stdout: "https://github.com/acme/app/pull/7\n" }, "pr view": { stdout: VIEW } };

  test("pushes only when there is no upstream, then opens the pull request and reads it back", async () => {
    const { adapter, calls, gitCalls } = harness(created, { gitFails: /@\{upstream\}/ });
    const pr = await adapter.createPr("/repo", { title: "T", body: "B", base: "dev", draft: true });
    expect(pr.number).toBe(7);
    expect(gitCalls.map((c) => c[0])).toEqual(["symbolic-ref", "rev-parse", "push", "symbolic-ref"]);
    expect(gitCalls[2]).toEqual(["push", "--set-upstream", "origin", "feature/x"]);
    expect(calls[0]?.args).toEqual(["pr", "create", "--repo", "acme/app", "--head", "feature/x", "--title", "T", "--body", "B", "--base", "dev", "--draft"]);
  });

  test("no push when the branch already has an upstream; base and draft are optional", async () => {
    const { adapter, calls, gitCalls } = harness(created);
    await adapter.createPr("/repo", { title: "T", body: "B" });
    expect(gitCalls.some((c) => c[0] === "push")).toBe(false);
    expect(calls[0]?.args).toEqual(["pr", "create", "--repo", "acme/app", "--head", "feature/x", "--title", "T", "--body", "B"]);
  });

  test("a failed push is a typed error and gh pr create never runs", async () => {
    const { adapter, calls } = harness(created, { gitFails: /@\{upstream\}|push/ });
    await expect(adapter.createPr("/repo", { title: "T", body: "B" })).rejects.toMatchObject({ code: ForgeErrorCode.CliFailed });
    expect(calls).toHaveLength(0);
  });
});

describe("environment", () => {
  test("every gh call gets the non-interactive flags and a timeout", async () => {
    const { adapter, calls } = harness({ "api graphql": { stdout: DETAIL } });
    await adapter.listChecks("/repo", 7);
    await adapter.updateBranch("/repo", 7);
    for (const call of calls) {
      expect(call.exe).toBe(GH);
      expect(call.options.env).toMatchObject({ GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" });
      expect(call.options.timeoutMs).toBeGreaterThan(0);
      expect(call.options.cwd).toBe("/repo");
    }
  });

  test("the flags are added even when the injected environment lacks them", async () => {
    const calls: ICall[] = [];
    const adapter = new GhCliForgeAdapter({ run: async (exe, args, options) => (calls.push({ exe, args, options }), { code: 0, stdout: DETAIL, stderr: "" }), remotes: () => github, env: () => ({ Path: "/bin" }), exists: () => true, platform: "linux" });
    await adapter.listChecks("/repo", 7);
    expect(calls[0]?.options.env).toMatchObject({ GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" });
  });
});

/** A runner that holds every call until the test lets it go; the signal rejects the held call like a killed child. */
function holding(scheduler: GitScheduler) {
  const started: string[] = [];
  const gates: Array<() => void> = [];
  let active = 0;
  let peak = 0;
  const run: GhRunner = (_exe, args, options) =>
    new Promise((resolve, reject) => {
      started.push(args.find((a) => a.startsWith("number="))?.slice(7) ?? "");
      active += 1;
      peak = Math.max(peak, active);
      const end = (): void => void (active -= 1);
      gates.push(() => (end(), resolve({ code: 0, stdout: DETAIL, stderr: "" })));
      options.signal?.addEventListener("abort", () => (end(), reject(new Error("killed"))), { once: true });
    });
  const adapter = new GhCliForgeAdapter({ run, remotes: () => github, env: () => ({ Path: "/bin" }), exists: () => true, platform: "linux", schedule: (request, signal) => scheduler.schedule({ cls: GitClass.Forge, ...request }, signal) });
  return { adapter, started, gates, stats: () => ({ active, peak }) };
}
const settle = async (): Promise<void> => {
  for (let n = 0; n < 5; n += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};
const outcome = (work: Promise<unknown>): Promise<string> => work.then(() => "ok", (error: unknown) => (error instanceof ForgeError ? error.code : String(error)));

describe("scheduling and abort", () => {
  test("50 reads never run more than 4 gh children at once", async () => {
    const h = holding(new GitScheduler());
    const all = Array.from({ length: 50 }, (_, n) => h.adapter.listChecks("/repo", n));
    for (let round = 0; round < 60 && h.started.length < 50; round += 1) {
      await settle();
      h.gates.splice(0).forEach((open) => open());
    }
    await Promise.all(all);
    expect(h.started.length).toBe(50);
    expect(h.stats().peak).toBe(4);
  });

  test("an interactive read behind the flood starts before the queued normal ones", async () => {
    const h = holding(new GitScheduler());
    const normal = Array.from({ length: 8 }, (_, n) => h.adapter.listChecks("/repo", n));
    await settle();
    const urgent = h.adapter.listChecks("/repo", 99, { priority: GitPriority.Interactive });
    await settle();
    expect(h.started.slice(0, 5)).toEqual(["0", "1", "2", "3", "99"]);
    h.gates.splice(0).forEach((open) => open());
    await settle();
    h.gates.splice(0).forEach((open) => open());
    await settle();
    h.gates.splice(0).forEach((open) => open());
    await Promise.all([...normal, urgent]);
  });

  test("a background read is refused with busy when the queue is full", async () => {
    const h = holding(new GitScheduler({ backgroundCap: 1 }));
    const bg = { priority: GitPriority.Background };
    const running = Array.from({ length: 4 }, (_, n) => h.adapter.listChecks("/repo", n));
    await settle();
    const queued = h.adapter.listChecks("/repo", 10, bg);
    await settle();
    expect(await outcome(h.adapter.listChecks("/repo", 11, bg))).toBe(ForgeErrorCode.Busy);
    h.gates.splice(0).forEach((open) => open());
    await settle();
    h.gates.splice(0).forEach((open) => open());
    await Promise.all([...running, queued]);
  });

  test("an abort while running rejects with aborted and frees the slot", async () => {
    const scheduler = new GitScheduler({ budgets: { forge: 1 }, reserve: 0 });
    const h = holding(scheduler);
    const controller = new AbortController();
    const first = outcome(h.adapter.listChecks("/repo", 1, { signal: controller.signal }));
    await settle();
    const second = h.adapter.listChecks("/repo", 2);
    await settle();
    expect(h.started).toEqual(["1"]);
    controller.abort();
    expect(await first).toBe(ForgeErrorCode.Aborted);
    await settle();
    expect(h.started).toEqual(["1", "2"]);
    h.gates.splice(0).forEach((open) => open());
    await second;
  });

  test("an abort while queued never calls the runner", async () => {
    const h = holding(new GitScheduler({ budgets: { forge: 1 }, reserve: 0 }));
    const blocker = h.adapter.listChecks("/repo", 1);
    await settle();
    const controller = new AbortController();
    const waiting = outcome(h.adapter.listChecks("/repo", 2, { signal: controller.signal }));
    await settle();
    controller.abort();
    expect(await waiting).toBe(ForgeErrorCode.Aborted);
    h.gates.splice(0).forEach((open) => open());
    await blocker;
    expect(h.started).toEqual(["1"]);
  });

  test("a call that is already aborted never calls the runner", async () => {
    const h = holding(new GitScheduler());
    expect(await outcome(h.adapter.listChecks("/repo", 1, { signal: AbortSignal.abort() }))).toBe(ForgeErrorCode.Aborted);
    expect(h.started).toEqual([]);
  });
});

describe("killProcessTree", () => {
  test.each([
    { platform: "win32" as const, taskkill: ["taskkill", ["/pid", "42", "/T", "/F"]], group: null },
    { platform: "linux" as const, taskkill: null, group: [-42, "SIGKILL"] },
  ])("$platform", ({ platform, taskkill, group }) => {
    const spawned: unknown[] = [];
    const killed: unknown[] = [];
    let direct = 0;
    killProcessTree({ pid: 42, kill: () => ((direct += 1), true) }, platform, ((exe: string, args: string[]) => (spawned.push([exe, args]), {})) as never, (pid, signal) => killed.push([pid, signal]));
    expect(spawned).toEqual(taskkill === null ? [] : [taskkill]);
    expect(killed).toEqual(group === null ? [] : [group]);
    expect(direct).toBe(0);
  });

  test("a failing group kill falls back to child.kill()", () => {
    let direct = 0;
    killProcessTree({ pid: 42, kill: () => ((direct += 1), true) }, "linux", undefined, () => {
      throw new Error("ESRCH");
    });
    expect(direct).toBe(1);
  });
});

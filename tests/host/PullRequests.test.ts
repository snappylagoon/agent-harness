import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { EventType } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import type { GitHost } from "@agent-harness/host/methods/Git";
import { createForgeStack, gitPrChecks, gitPrComment, gitPrComments, gitPrCreate, gitPrCurrent, gitPrDetail, gitPrMerge, gitPrResolveThread, gitPrUnwatch, gitPrUpdateBranch, gitPrWatch, disposeForgePrWatch } from "@agent-harness/host/methods/PullRequests";
import { forgeWatchOf } from "@agent-harness/host/methods/ForgeWatchService";
import { FORGE_WATCH } from "@agent-harness/host/methods/ForgeWatcher";
import type { IClock } from "@agent-harness/host/taskfolders";
import { ProviderId } from "@agent-harness/core";
import { ForgeError, ForgeErrorCode, GITHUB_CAPABILITIES, GitPriority } from "@agent-harness/plugin-projects";
import type { ChangeRequestProvider, ForgeAdapter, IPostComment, IPr, RepoRef } from "@agent-harness/plugin-projects";

setDefaultTimeout(60_000);

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
let base: string;
let host: IHost;
let sessionId: string;
let folder: string;
let running = false;
const seen: { type: string; data: Record<string, unknown> }[] = [];
const calls: string[] = [];

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "prm-"));
  folder = join(base, "repo");
  host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${base.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    projects: join(base, "projects-base"),
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  sessionId = (await host.createSession({ caller: ann })).session.id;
}, 60_000);

afterAll(async () => {
  await host.dispose();
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
  }
});

const hostLike = (): GitHost => ({
  tenant: host.tenant,
  withEnv: (work) => host.withEnv(work),
  bus: async () => {
    const bus = await host.bus();
    return { ...bus, publish: async (event: never) => { seen.push(event); return await bus.publish(event); } } as never;
  },
  listTurns: async (input) => (running ? ({ items: [{ state: "running" }] } as never) : await host.listTurns(input)),
  getProject: (input) => host.getProject(input),
  client: { catalogue: { providers: async () => [], providerModels: async () => [] } } as never,
  sessionGitFolders: async () => [folder],
});

const PR = { number: 7, title: "t", url: "u", state: "OPEN", author: "a", headRef: "f", baseRef: "main", updatedAt: "now", linkedIssues: [], mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: null, counts: { passing: 1, failing: 0, pending: 0, unresolvedThreads: 0, totalComments: 0, humanComments: 0, botComments: 0 } } as unknown as IPr;
let failWith: Error | null = null;
let detailCalls = 0;
const record = (name: string) => async (...args: unknown[]): Promise<void> => {
  calls.push(`${name}:${JSON.stringify(args.slice(1))}`);
  if (failWith !== null) throw failWith;
};
type Forge = ForgeAdapter & ChangeRequestProvider;
const legacy: ForgeAdapter = {
  currentPr: async () => ({ status: "ok", pr: PR }),
  listChecks: async () => [{ id: "1", name: "unit", status: "completed", conclusion: "success" }],
  listComments: async () => [],
  prDetail: async () => {
    detailCalls += 1;
    return { pr: PR, checks: [{ id: "1", name: "unit", status: "completed", conclusion: "success" }], threads: [], stack: null };
  },
  createPr: async (...args) => { await record("create")(...args); return PR; },
  updateBranch: record("update"),
  mergePr: record("merge"),
  postComment: record("comment"),
  resolveThread: record("resolve"),
};
/** The legacy adapter methods seen through the provider interface, as the gh adapter does. */
const at = (repo: string | RepoRef): string => (typeof repo === "string" ? repo : repo.dir ?? repo.repo);
const forge: Forge = {
  ...legacy,
  id: ProviderId.Github,
  capabilities: GITHUB_CAPABILITIES,
  current: (repo) => legacy.currentPr(repo.dir ?? repo.repo),
  detail: (repo, number) => legacy.prDetail(repo.dir ?? repo.repo, number),
  create: (repo, input) => legacy.createPr(repo.dir ?? repo.repo, input),
  merge: (repo, input) => legacy.mergePr(repo.dir ?? repo.repo, input),
  updateBranch: (repo: string | RepoRef, number: number) => legacy.updateBranch(at(repo), number),
  postComment: (repo: string | RepoRef, input: IPostComment) => legacy.postComment(at(repo), input),
  resolveThread: (repo: string | RepoRef, threadId: string, resolved: boolean) => legacy.resolveThread(at(repo), threadId, resolved),
};

const input = (extra: object = {}): never => ({ caller: ann, target: { get sessionId() { return sessionId; } }, repo: folder, forge, prNumber: 7, ...extra }) as never;
const refusal = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
  } catch (error) {
    return (error as { code: string }).code;
  }
  return "none";
};

const writes = [
  ["create", (extra: object) => gitPrCreate(hostLike(), input({ title: "t", body: "b", ...extra })), true],
  ["update_branch", (extra: object) => gitPrUpdateBranch(hostLike(), input(extra)), true],
  ["merge", (extra: object) => gitPrMerge(hostLike(), input({ method: "squash", ...extra })), true],
  ["comment", (extra: object) => gitPrComment(hostLike(), input({ body: "hi", ...extra })), false],
  ["resolve_thread", (extra: object) => gitPrResolveThread(hostLike(), input({ threadId: "th", resolved: true, ...extra })), false],
] as const;

const reads = [
  ["current", (extra: object) => gitPrCurrent(hostLike(), input(extra))],
  ["checks", (extra: object) => gitPrChecks(hostLike(), input(extra))],
  ["comments", (extra: object) => gitPrComments(hostLike(), input(extra))],
  ["detail", (extra: object) => gitPrDetail(hostLike(), input(extra))],
] as const;

describe("git.pr.* host", () => {
  test("reads map the adapter results", async () => {
    expect(await gitPrCurrent(hostLike(), input())).toEqual({ status: "ok", pr: PR });
    expect((await gitPrChecks(hostLike(), input())).checks[0]?.name).toBe("unit");
    expect(await gitPrComments(hostLike(), input())).toEqual({ threads: [] });
  });

  test("detail returns the pull request, checks and threads from one forge call", async () => {
    detailCalls = 0;
    const detail = await gitPrDetail(hostLike(), input({ forge: { ...forge } }));
    expect([detail.pr, detail.checks.map((check) => check.name), detail.threads]).toEqual([PR, ["unit"], []]);
    expect(detailCalls).toBe(1);
  });

  test.each([...reads.map(([name, run]) => [name, run] as const), ...writes.map(([name, run]) => [name, run] as const)])("%s refuses a repo outside the target", async (_name, run) => {
    expect(await refusal(run({ repo: join(base, "elsewhere") }))).toBe(AiErrorCode.InvalidInput);
  });

  test.each([...reads.map(([name, run]) => [name, run] as const), ...writes.map(([name, run]) => [name, run] as const)])("%s refuses another caller", async (_name, run) => {
    expect(await refusal(run({ caller: bob }))).toMatch(/^session_(forbidden|not_found)$/);
  });

  test.each(writes.filter((row) => row[2]))("%s is refused turn_in_progress while a turn runs, without a forge call", async (_name, run) => {
    calls.length = 0;
    running = true;
    try {
      expect(await refusal(run({}))).toBe(AiErrorCode.TurnInProgress);
    } finally {
      running = false;
    }
    expect(calls).toEqual([]);
  });

  test.each([["create", true], ["update_branch", true], ["merge", true], ["comment", false], ["resolve_thread", false]] as const)("%s publishes git.working_tree_changed: %s", async (name, publishes) => {
    seen.length = 0;
    await writes.find((row) => row[0] === name)![1]({});
    expect(seen.map((event) => event.type)).toEqual(publishes ? [EventType.GitWorkingTreeChanged] : []);
    if (publishes) expect(seen[0]!.data).toMatchObject({ repo: folder, session_id: sessionId });
  });

  test("merge passes the method and delete_branch to the forge", async () => {
    calls.length = 0;
    await gitPrMerge(hostLike(), input({ method: "rebase", deleteBranch: true }));
    expect(calls).toEqual([`merge:[{"number":7,"method":"rebase","deleteBranch":true}]`]);
  });

  test("a forge failure is git_failed and publishes nothing", async () => {
    seen.length = 0;
    failWith = new ForgeError(ForgeErrorCode.CliFailed, "gh failed\nmore");
    try {
      expect(await refusal(gitPrMerge(hostLike(), input({ method: "merge" })))).toBe(AiErrorCode.GitFailed);
    } finally {
      failWith = null;
    }
    expect(seen).toEqual([]);
  });
});

describe("git.pr.watch host", () => {
  const timers: { at: number; run: () => void; id: number }[] = [];
  let now = 0;
  let nextId = 0;
  const clock: IClock = {
    now: () => now,
    setTimer: (run, ms) => { const id = ++nextId; timers.push({ at: now + ms, run, id }); return id; },
    clearTimer: (handle) => { const at = timers.findIndex((one) => one.id === handle); if (at >= 0) timers.splice(at, 1); },
  };
  const advance = (ms: number): void => {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((one) => one.at <= end).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      timers.splice(timers.indexOf(due), 1);
      now = Math.max(now, due.at);
      due.run();
    }
    now = end;
  };
  let state: IPr["state"] = "OPEN";
  const watchForge: Forge = { ...forge, detail: async () => ({ pr: { ...PR, state }, checks: [], threads: [], stack: null }) };
  let gh: GitHost;
  beforeAll(() => { gh = hostLike(); });
  const watchInput = (clientId: string) => input({ forge: watchForge, clientId, watch: { clock, random: () => 0.5 } });
  const key = () => ({ provider: "github", repo: folder, number: 7 });
  const until = async (done: () => boolean): Promise<void> => {
    for (let i = 0; i < 400 && !done(); i++) await Bun.sleep(5);
    expect(done()).toBe(true);
  };

  afterAll(() => disposeForgePrWatch(gh));

  test("watch returns ok; a second client shares the one watch; the last unwatch stops it after 30 s", async () => {
    expect(await gitPrWatch(gh, watchInput("c1"))).toMatchObject({ ok: true });
    await gitPrWatch(gh, watchInput("c2"));
    const service = forgeWatchOf(gh);
    expect(service.watcher.size()).toBe(1);
    await until(() => service.watcher.revisionOf(key()) === 1);
    expect(await gitPrUnwatch(gh, watchInput("c1"))).toEqual({ ok: true });
    advance(FORGE_WATCH.stopDelay + 1);
    expect(service.watcher.size()).toBe(1);
    await gitPrUnwatch(gh, watchInput("c2"));
    advance(FORGE_WATCH.stopDelay + 1);
    expect(service.watcher.size()).toBe(0);
  });

  test("a changed detail publishes forge.pr_changed once with revision 2", async () => {
    seen.length = 0;
    state = "OPEN";
    await gitPrWatch(gh, watchInput("c3"));
    const service = forgeWatchOf(gh);
    await until(() => service.watcher.revisionOf(key()) === 1);
    expect(seen.filter((event) => event.type === EventType.ForgePrChanged)).toEqual([]);
    state = "MERGED";
    await gitPrMerge(gh, input({ forge: watchForge, method: "merge" }));
    await until(() => seen.some((event) => event.type === EventType.ForgePrChanged));
    const changes = seen.filter((event) => event.type === EventType.ForgePrChanged);
    expect(changes).toHaveLength(1);
    expect(changes[0]!.data).toMatchObject({ repo: folder, provider: "github", number: 7, revision: 2 });
  });

  test("a write on a pull request without a watch publishes no forge event", async () => {
    seen.length = 0;
    await gitPrMerge(gh, input({ forge: { ...forge }, method: "merge" }));
    expect(seen.some((event) => event.type === EventType.ForgePrChanged)).toBe(false);
  });

  test("watch refuses a repo outside the target", async () => {
    expect(await refusal(gitPrWatch(gh, input({ forge: watchForge, clientId: "c9", repo: join(base, "elsewhere") })))).toBe(AiErrorCode.InvalidInput);
  });
});

describe("forge stack cache", () => {
  const ctl = new AbortController().signal;
  const make = () => {
    let clock = 1_000;
    let reads = 0;
    const counted: Forge = { ...forge, current: async () => { reads += 1; return { status: "ok", pr: PR }; } };
    const stack = createForgeStack({ adapter: counted, now: () => clock });
    return { stack, reads: () => reads, advance: (ms: number) => { clock += ms; } };
  };
  const dir = "C:/no/such/repo";

  test("a second current read inside the TTL does not call the adapter", async () => {
    const { stack, reads } = make();
    const repo = await stack.repoOf(dir);
    await stack.provider.current(repo, ctl, { priority: GitPriority.Interactive });
    await stack.provider.current(repo, ctl, { priority: GitPriority.Interactive });
    expect(reads()).toBe(1);
  });

  test("a write invalidates the next read", async () => {
    const { stack, reads } = make();
    const repo = await stack.repoOf(dir);
    await stack.provider.current(repo, ctl);
    await stack.provider.merge(repo, { number: 7, method: "squash" }, ctl);
    await stack.provider.current(repo, ctl);
    expect(reads()).toBe(2);
  });

  test("a stale read returns the old value and triggers one refresh", async () => {
    const { stack, reads, advance } = make();
    const repo = await stack.repoOf(dir);
    await stack.provider.current(repo, ctl);
    advance(60_000);
    const [one, two] = await Promise.all([stack.provider.current(repo, ctl), stack.provider.current(repo, ctl)]);
    expect(one).toEqual(two);
    expect(reads()).toBe(2);
  });

  test("a folder without a remote maps to a dir-based RepoRef", async () => {
    expect(await make().stack.repoOf(dir)).toEqual({ host: "local", repo: dir, dir });
  });
});

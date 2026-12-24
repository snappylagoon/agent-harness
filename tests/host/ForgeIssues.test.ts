import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode, ProviderId } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import type { GitHost } from "@agent-harness/host/methods/Git";
import { gitIssuesComments, gitIssuesGet, gitIssuesList, resolveSource } from "@agent-harness/host/methods/ForgeIssues";
import { ForgeError, ForgeErrorCode, GITHUB_CAPABILITIES, remoteOf } from "@agent-harness/plugin-projects";
import type { IRemote, IssueDetail, IssueQuery, IssueSummary, IssueTracker, TrackerSource } from "@agent-harness/plugin-projects";

setDefaultTimeout(60_000);

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const origin = remoteOf("origin", "https://github.com/acme/app.git");
const upstream = remoteOf("upstream", "git@github.com:org/app.git");
const gitlab = remoteOf("origin", "https://gitlab.com/acme/app.git");
const custom = remoteOf("origin", "https://git.example.org/acme/app.git");
const gh = (project: string, host = "github.com"): { source: TrackerSource } => ({ source: { provider: ProviderId.Github, host, project } });

describe("resolveSource", () => {
  const unavailable = (reason: string) => expect.objectContaining({ status: "unavailable", reason });
  const rows: readonly [string, Parameters<typeof resolveSource>[0], unknown][] = [
    ["the origin remote", { remotes: [origin, upstream] }, gh("acme/app")],
    ["the upstream remote of a fork", { remotes: [origin, upstream], explicit: { remote: "upstream" } }, gh("org/app")],
    ["a remote that is not named origin when there is one remote", { remotes: [remoteOf("fork", "https://github.com/me/app")] }, gh("me/app")],
    ["the project setting over the remote", { remotes: [origin], setting: { provider: ProviderId.Github, project: "other/repo" } }, gh("other/repo")],
    ["an explicit source over the setting", { remotes: [origin], setting: { provider: ProviderId.Github, project: "other/repo" }, explicit: { provider: ProviderId.Github, project: "x/y", host: "ghe.example" } }, gh("x/y", "ghe.example")],
    ["an explicit source with no host takes the host of the remote", { remotes: [origin], explicit: { provider: ProviderId.Github, project: "x/y" } }, gh("x/y")],
    ["no remote", { remotes: [] }, unavailable("no_remote")],
    ["a missing upstream remote", { remotes: [origin], explicit: { remote: "upstream" } }, unavailable("no_remote")],
    ["a host with no tracker", { remotes: [custom] }, unavailable("unsupported_forge")],
  ];
  test.each(rows)("%s", (_name, input, expected) => {
    expect(resolveSource(input)).toEqual(expected as never);
  });

  test("a gitlab remote names the gitlab provider", () => {
    expect(resolveSource({ remotes: [gitlab] })).toEqual({ source: { provider: ProviderId.Gitlab, host: "gitlab.com", project: "acme/app" } });
  });
});

let base: string;
let host: IHost;
let sessionId: string;
let folder: string;
let tracker: IssueTracker;
let remotes: readonly IRemote[] = [origin];
let failWith: Error | null = null;
let unavailable = false;
const calls: string[] = [];

const ISSUE: IssueSummary = { ref: { provider: ProviderId.Github, id: "I_1", key: "#1" }, title: "t", url: "u", state: "open", author: "a", assignees: [], labels: ["bug"], commentCount: 2, updatedAt: "now" };

const fake = (): IssueTracker => ({
  id: ProviderId.Github,
  capabilities: GITHUB_CAPABILITIES,
  list: async (source: TrackerSource, query: IssueQuery) => {
    calls.push(`list:${source.project}:${JSON.stringify(query)}`);
    if (unavailable) return { status: "unavailable", reason: "auth_required", detail: "gh auth login" };
    return { status: "ok", page: { items: [ISSUE], nextCursor: "c2", total: 5 } };
  },
  get: async (_source, ref) => {
    if (failWith !== null) throw failWith;
    return { ...ISSUE, ref, body: "b", createdAt: "then" } satisfies IssueDetail;
  },
  comments: async (_source, _ref, cursor) => {
    calls.push(`comments:${cursor ?? "-"}`);
    return { items: [{ id: "1", author: "bot", body: "x", createdAt: "now", isBot: true }], nextCursor: cursor === undefined ? "n" : undefined };
  },
});

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "fgi-"));
  folder = join(base, "repo");
  tracker = fake();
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

const hostLike = (): GitHost & { getSessionProject: IHost["getSessionProject"] } => ({
  tenant: host.tenant,
  withEnv: (work) => host.withEnv(work),
  bus: () => host.bus(),
  listTurns: (input) => host.listTurns(input),
  getProject: (input) => host.getProject(input),
  getSessionProject: (input) => host.getSessionProject(input),
  client: { catalogue: { providers: async () => [], providerModels: async () => [] } } as never,
  sessionGitFolders: async () => [folder],
});

const input = (extra: object = {}): never => ({ caller: ann, target: { get sessionId() { return sessionId; } }, repo: folder, tracker, remotes: async () => remotes, ...extra }) as never;
const REF = { provider: ProviderId.Github, id: "I_1", key: "#1" };
const refusal = async (work: Promise<unknown>): Promise<{ code: string; message: string }> => {
  try {
    await work;
  } catch (error) {
    return error as { code: string; message: string };
  }
  return { code: "none", message: "" };
};

describe("git.issues.* host", () => {
  test("list answers the items, cursor, capabilities and the source used", async () => {
    calls.length = 0;
    const out = await gitIssuesList(hostLike(), input({ text: "crash", labels: ["bug"] }));
    expect(out).toEqual({ status: "ok", items: [ISSUE], nextCursor: "c2", total: 5, capabilities: GITHUB_CAPABILITIES, source: { provider: "github", host: "github.com", project: "acme/app" } });
    expect(calls).toEqual([`list:acme/app:${JSON.stringify({ text: "crash", state: "open", labels: ["bug"], sort: "updated", limit: 25 })}`]);
  });

  test("an explicit source picks the upstream remote", async () => {
    remotes = [origin, upstream];
    calls.length = 0;
    await gitIssuesList(hostLike(), input({ source: { remote: "upstream" } }));
    expect(calls[0]).toStartWith("list:org/app:");
    remotes = [origin];
  });

  test("unavailable is a value, from the tracker and from the remote", async () => {
    unavailable = true;
    try {
      expect(await gitIssuesList(hostLike(), input())).toEqual({ status: "unavailable", reason: "auth_required", detail: "gh auth login" });
    } finally {
      unavailable = false;
    }
    remotes = [];
    try {
      expect(await gitIssuesList(hostLike(), input())).toMatchObject({ status: "unavailable", reason: "no_remote" });
    } finally {
      remotes = [origin];
    }
  });

  test("get answers the detail; an unknown issue is invalid_input", async () => {
    expect((await gitIssuesGet(hostLike(), input({ ref: REF }))).body).toBe("b");
    failWith = new ForgeError(ForgeErrorCode.NotFound, "gone");
    try {
      expect(await refusal(gitIssuesGet(hostLike(), input({ ref: REF })))).toMatchObject({ code: AiErrorCode.InvalidInput, message: "issue not found" });
    } finally {
      failWith = null;
    }
  });

  test("another failure of the tracker is git_failed", async () => {
    failWith = new ForgeError(ForgeErrorCode.CliFailed, "gh failed\nmore");
    try {
      expect((await refusal(gitIssuesGet(hostLike(), input({ ref: REF })))).code).toBe(AiErrorCode.GitFailed);
    } finally {
      failWith = null;
    }
  });

  test("comments pass the cursor through", async () => {
    calls.length = 0;
    expect((await gitIssuesComments(hostLike(), input({ ref: REF }))).nextCursor).toBe("n");
    expect((await gitIssuesComments(hostLike(), input({ ref: REF, cursor: "n" }))).nextCursor).toBeUndefined();
    expect(calls).toEqual(["comments:-", "comments:n"]);
  });

  test("a ref of another provider is invalid_input", async () => {
    expect((await refusal(gitIssuesGet(hostLike(), input({ ref: { ...REF, provider: ProviderId.Jira } })))).code).toBe(AiErrorCode.InvalidInput);
  });

  test("get with no source found is invalid_input with the reason", async () => {
    remotes = [];
    try {
      expect(await refusal(gitIssuesGet(hostLike(), input({ ref: REF })))).toMatchObject({ code: AiErrorCode.InvalidInput, message: "the repo has no remote" });
    } finally {
      remotes = [origin];
    }
  });

  test.each([
    ["list", (extra: object) => gitIssuesList(hostLike(), input(extra))],
    ["get", (extra: object) => gitIssuesGet(hostLike(), input({ ref: REF, ...extra }))],
    ["comments", (extra: object) => gitIssuesComments(hostLike(), input({ ref: REF, ...extra }))],
  ] as const)("%s refuses a repo outside the target", async (_name, run) => {
    expect((await refusal(run({ repo: join(base, "elsewhere") }))).code).toBe(AiErrorCode.InvalidInput);
  });

  test("another caller is refused", async () => {
    expect((await refusal(gitIssuesList(hostLike(), input({ caller: bob })))).code).toMatch(/^session_(forbidden|not_found)$/);
  });
});

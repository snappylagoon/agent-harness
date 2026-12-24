import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ProviderId } from "@agent-harness/core";
import { ForgeErrorCode, ForgeUnavailableReason } from "@agent-harness/plugin-projects/ForgeAdapter";
import { GhCliIssueTracker } from "@agent-harness/plugin-projects/GhCliIssueTracker";
import type { GhRunner, IGhRunOptions, IGhRunResult } from "@agent-harness/plugin-projects/GhCliForgeAdapter";
import { parseIssueComments, parseIssueDetail, parseIssueSearch } from "@agent-harness/plugin-projects/GhIssueParse";
import { GitClass, GitScheduler } from "@agent-harness/plugin-projects/GitScheduler";
import { IssueState } from "@agent-harness/plugin-projects/ProviderTypes";
import type { IssueRef, TrackerSource } from "@agent-harness/plugin-projects/ProviderTypes";

import { runIssueTrackerConformance } from "./helpers/ProviderConformance";

const GH = join("/bin", "gh");
const SOURCE: TrackerSource = { provider: ProviderId.Github, host: "github.com", project: "acme/app" };
const fixture = (name: string): string => readFileSync(join(import.meta.dir, "fixtures", "gh", name), "utf8");
const ref = (n: number): IssueRef => ({ provider: ProviderId.Github, id: `I_kwDO${String(n)}`, key: `#${String(n)}` });
const signal = (): AbortSignal => new AbortController().signal;

interface ICall {
  readonly args: readonly string[];
  readonly options: IGhRunOptions;
}

const argValue = (args: readonly string[], name: string): string | undefined => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);

/** A runner that answers by the GraphQL document and the cursor, from the recorded fixtures. */
function harness(mode: "ok" | "auth" = "ok", present = true) {
  const calls: ICall[] = [];
  const run: GhRunner = async (_exe, args, options) => {
    calls.push({ args, options });
    const result = (part: Partial<IGhRunResult>): IGhRunResult => ({ code: 0, stdout: "", stderr: "", ...part });
    if (mode === "auth") return result({ code: 4, stderr: fixture("auth-error.stderr.txt") });
    const query = argValue(args, "query") ?? "";
    const after = argValue(args, "after");
    if (query.includes("search(")) return result({ stdout: fixture(after === undefined ? "issues-search-page1.json" : "issues-search-page2.json") });
    if (argValue(args, "number") === "999") return result({ code: 1, stderr: fixture("not-found.stderr.txt") });
    if (query.includes("comments(")) return result({ stdout: fixture(after === undefined ? "issue-comments-page1.json" : "issue-comments-page2.json") });
    return result({ stdout: fixture("issue-detail.json") });
  };
  const scheduler = new GitScheduler({ budgets: { forge: 4 }, reserve: 0 });
  const tracker = new GhCliIssueTracker({ run, env: () => ({ Path: "/bin" }), exists: (p) => p === GH && present, platform: "linux", schedule: (request, sig) => scheduler.schedule({ cls: GitClass.Forge, ...request }, sig) });
  return { tracker, calls };
}

describe("GhCliIssueTracker", () => {
  test("list runs one gh api graphql spawn per page with an argument array", async () => {
    const { tracker, calls } = harness();
    const result = await tracker.list(SOURCE, { limit: 2 }, signal());
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args.slice(0, 2)).toEqual(["api", "graphql"]);
    expect(argValue(calls[0]!.args, "q")).toBe("repo:acme/app is:issue is:open sort:updated-desc");
    expect(argValue(calls[0]!.args, "first")).toBe("2");
    if (result.status !== "ok") throw new Error("expected ok");
    expect(result.page.items.map((i) => i.ref.key)).toEqual(["#1", "#2"]);
    expect(result.page.total).toBe(3);
    expect(result.page.nextCursor).toBe("Y3Vyc29yOjI=");
  });

  test("list passes the cursor through and ends on the last page", async () => {
    const { tracker, calls } = harness();
    const result = await tracker.list(SOURCE, { limit: 2, cursor: "Y3Vyc29yOjI=" }, signal());
    expect(argValue(calls[0]!.args, "after")).toBe("Y3Vyc29yOjI=");
    if (result.status !== "ok") throw new Error("expected ok");
    expect(result.page.items[0]!.state).toBe(IssueState.Closed);
    expect(result.page.nextCursor).toBeUndefined();
  });

  test("get reads the issue by owner, name and number", async () => {
    const { tracker, calls } = harness();
    const detail = await tracker.get(SOURCE, ref(1), signal());
    expect(detail).toMatchObject({ title: "Issue 1", milestone: "v1", assignees: ["bo"], labels: ["bug", "good first issue"], commentCount: 4 });
    expect(argValue(calls[0]!.args, "owner")).toBe("acme");
    expect(argValue(calls[0]!.args, "number")).toBe("1");
  });

  test("comments flag the bot and page by cursor", async () => {
    const { tracker } = harness();
    const first = await tracker.comments(SOURCE, ref(1), undefined, signal());
    expect(first.items.map((c) => c.isBot)).toEqual([false, true]);
    expect(first.nextCursor).toBe("Q1");
    expect((await tracker.comments(SOURCE, ref(1), "Q1", signal())).nextCursor).toBeUndefined();
  });

  test("a non-github host passes --hostname", async () => {
    const { tracker, calls } = harness();
    await tracker.list({ ...SOURCE, host: "ghe.example" }, { limit: 1 }, signal());
    expect(calls[0]!.args.slice(2, 4)).toEqual(["--hostname", "ghe.example"]);
  });

  test("an unknown issue rejects with not_found", async () => {
    await expect(harness().tracker.get(SOURCE, ref(999), signal())).rejects.toMatchObject({ code: ForgeErrorCode.NotFound });
  });

  test.each([
    ["gh missing", harness("ok", false), ForgeUnavailableReason.CliMissing],
    ["not signed in", harness("auth"), ForgeUnavailableReason.AuthRequired],
    ["another provider", harness(), ForgeUnavailableReason.UnsupportedForge],
  ] as const)("list reports %s as a value", async (name, { tracker }, reason) => {
    const source = name === "another provider" ? { ...SOURCE, provider: ProviderId.Linear } : SOURCE;
    expect(await tracker.list(source, { limit: 2 }, signal())).toMatchObject({ status: "unavailable", reason });
  });

  test("an aborted signal never spawns gh", async () => {
    const { tracker, calls } = harness();
    await expect(tracker.list(SOURCE, { limit: 2 }, AbortSignal.abort(new Error("stop")))).rejects.toThrow("stop");
    expect(calls).toHaveLength(0);
  });
});

describe("GhIssueParse", () => {
  test("search keeps order, total and cursor", () => {
    const page = parseIssueSearch(fixture("issues-search-page1.json"));
    expect(page.items.map((i) => i.ref.key)).toEqual(["#1", "#2"]);
    expect(page.items[0]!.ref).toEqual({ provider: ProviderId.Github, id: "I_kwDO1", key: "#1" });
  });

  test("detail reads body, createdAt and closedAt", () => {
    expect(parseIssueDetail(fixture("issue-detail.json"))).toMatchObject({ body: expect.stringContaining("Steps"), createdAt: "2026-12-01T09:00:00Z" });
  });

  test.each([
    ["search without data", () => parseIssueSearch("{}")],
    ["search that is not json", () => parseIssueSearch("nope")],
    ["comments without nodes", () => parseIssueComments('{"data":{"repository":{"issue":{"comments":{}}}}}')],
  ])("%s throws bad_output", (_name, parse) => {
    expect(parse).toThrow(expect.objectContaining({ code: ForgeErrorCode.BadOutput }));
  });

  test.each([
    ["detail of a null issue", () => parseIssueDetail(fixture("issue-not-found.json"))],
    ["comments of a null issue", () => parseIssueComments(fixture("issue-not-found.json"))],
  ])("%s throws not_found", (_name, parse) => {
    expect(parse).toThrow(expect.objectContaining({ code: ForgeErrorCode.NotFound }));
  });
});

runIssueTrackerConformance("github (recorded gh output)", () => {
  let mode: "ok" | "auth" = "ok";
  const base = harness();
  const switching = harness("auth");
  return {
    provider: new Proxy(base.tracker, { get: (target, key, receiver) => Reflect.get(mode === "auth" ? switching.tracker : target, key, receiver) as unknown }),
    source: SOURCE,
    knownRef: ref(1),
    missingRef: ref(999),
    makeUnavailable: () => void (mode = "auth"),
  };
});

import { describe, expect, test } from "bun:test";

import { ProviderId } from "@agent-harness/core";
import { CachedChangeRequestProvider } from "@agent-harness/plugin-projects/CachedChangeRequestProvider";
import { CachedIssueTracker } from "@agent-harness/plugin-projects/CachedIssueTracker";
import { ForgeCache, ForgeTtl } from "@agent-harness/plugin-projects/ForgeCache";
import { GitPriority } from "@agent-harness/plugin-projects/GitScheduler";
import { IssueState } from "@agent-harness/plugin-projects/ProviderTypes";
import type { IssueQuery, RepoRef, TrackerSource } from "@agent-harness/plugin-projects/ProviderTypes";
import { FakeProvider } from "./helpers/FakeProvider";

const SIGNAL = new AbortController().signal;
const REPO: RepoRef = { host: "github.com", repo: "o/r" };
const SOURCE: TrackerSource = { provider: ProviderId.Linear, host: "linear.app", project: "ENG" };
const QUERY: IssueQuery = { limit: 2 };

/** A FakeProvider that counts its calls. */
class Counting extends FakeProvider {
  calls: Record<string, number> = {};
  private bump(name: string): void {
    this.calls[name] = (this.calls[name] ?? 0) + 1;
  }
  override async current(...a: Parameters<FakeProvider["current"]>) {
    this.bump("current");
    return super.current(...a);
  }
  override async detail(...a: Parameters<FakeProvider["detail"]>) {
    this.bump("detail");
    return super.detail(...a);
  }
  override async list(...a: Parameters<FakeProvider["list"]>) {
    this.bump("list");
    return super.list(...a);
  }
  override async get(...a: Parameters<FakeProvider["get"]>) {
    this.bump("get");
    return super.get(...a);
  }
  override async comments(...a: Parameters<FakeProvider["comments"]>) {
    this.bump("comments");
    return super.comments(...a);
  }
}

function setup() {
  const clock = { t: 1_000_000 };
  const published: string[] = [];
  const cache = new ForgeCache({ now: () => clock.t, publish: (p) => published.push(p) });
  const inner = new Counting(ProviderId.Linear);
  return { clock, published, cache, inner };
}

describe("CachedChangeRequestProvider", () => {
  test("keeps id and capabilities of the inner provider", () => {
    const { cache, inner } = setup();
    const p = new CachedChangeRequestProvider(inner, cache);
    expect([p.id, p.capabilities]).toEqual([inner.id, inner.capabilities]);
  });

  test("reads hit the cache until the TTL ends", async () => {
    const { cache, inner, clock } = setup();
    const p = new CachedChangeRequestProvider(inner, cache);
    await p.detail(REPO, 1, SIGNAL);
    await p.detail(REPO, 1, SIGNAL);
    await p.current(REPO, SIGNAL);
    await p.current(REPO, SIGNAL);
    expect(inner.calls).toEqual({ detail: 1, current: 1 });
    clock.t += ForgeTtl.detail + 1;
    const stale = await p.detailCached(REPO, 1, SIGNAL);
    expect(stale.stale).toBe(true);
  });

  test("force reads again and an unavailable value lives only the failure TTL", async () => {
    const { cache, inner, clock } = setup();
    const p = new CachedChangeRequestProvider(inner, cache);
    inner.unavailable = true;
    expect((await p.current(REPO, SIGNAL)).status).toBe("unavailable");
    inner.unavailable = false;
    clock.t += ForgeTtl.failure + 1;
    await p.current(REPO, SIGNAL, { force: true });
    expect((await p.current(REPO, SIGNAL)).status).toBe("ok");
    expect(inner.calls.current).toBe(2);
  });

  const writes: Array<[string, (p: CachedChangeRequestProvider) => Promise<unknown>]> = [
    ["create", (p) => p.create(REPO, { title: "t", body: "", head: "h", base: "b", draft: false }, SIGNAL)],
    ["updateBranch", (p) => p.updateBranch(REPO, 1, SIGNAL)],
    ["merge", (p) => p.merge(REPO, { number: 1, method: "merge" } as never, SIGNAL)],
    ["postComment", (p) => p.postComment(REPO, { number: 1, body: "x" } as never, SIGNAL)],
    ["resolveThread", (p) => p.resolveThread(REPO, "t1", true, SIGNAL)],
  ];
  test.each(writes)("%s invalidates the PR keys of the repo and publishes once", async (_n, run) => {
    const { cache, inner, published } = setup();
    const p = new CachedChangeRequestProvider(inner, cache);
    await p.detail(REPO, 1, SIGNAL);
    await run(p);
    expect(published).toEqual(["linear|github.com|o/r|pr."]);
    await p.detail(REPO, 1, SIGNAL);
    expect(inner.calls.detail).toBe(2);
  });

  test("a rate limit hook feeds the gate", async () => {
    const { cache, inner, clock } = setup();
    const p = new CachedChangeRequestProvider(inner, cache, { rateLimit: () => ({ remaining: 1, limit: 100, resetAt: clock.t + 1000 }) });
    await p.current(REPO, SIGNAL);
    expect(cache.gateClosed()).toBe(true);
  });
});

describe("CachedIssueTracker", () => {
  test("list, get and comments are cached by their own keys", async () => {
    const { cache, inner } = setup();
    const t = new CachedIssueTracker(inner, cache);
    const ref = inner.issues[0]!.ref;
    for (let i = 0; i < 2; i++) {
      await t.list(SOURCE, QUERY, SIGNAL);
      await t.get(SOURCE, ref, SIGNAL);
      await t.comments(SOURCE, ref, undefined, SIGNAL);
    }
    await t.list(SOURCE, { ...QUERY, state: IssueState.Closed }, SIGNAL);
    await t.comments(SOURCE, ref, "1", SIGNAL);
    expect(inner.calls).toEqual({ list: 2, get: 1, comments: 2 });
  });

  test("a closed issue lives 15 minutes", async () => {
    const { cache, inner, clock } = setup();
    const t = new CachedIssueTracker(inner, cache);
    const closed = inner.issues[1]!;
    await t.get(SOURCE, closed.ref, SIGNAL);
    clock.t += ForgeTtl.issueDetail + 1;
    expect((await t.getCached(SOURCE, closed.ref, SIGNAL)).stale).toBe(false);
    clock.t += ForgeTtl.closedOrMerged;
    expect((await t.getCached(SOURCE, closed.ref, SIGNAL)).stale).toBe(true);
  });

  test("hits and misses are counted", async () => {
    const { cache, inner } = setup();
    const t = new CachedIssueTracker(inner, cache);
    await t.list(SOURCE, QUERY, SIGNAL);
    await t.list(SOURCE, QUERY, SIGNAL);
    await t.list(SOURCE, QUERY, SIGNAL);
    expect(cache.stats()).toMatchObject({ hits: 2, misses: 1 });
  });
});


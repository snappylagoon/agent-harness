import { describe, expect, test } from "bun:test";

import { PROVIDER_CAPABILITY_KEYS, ProviderId } from "@agent-harness/core";
import type { ChangeRequestProvider } from "@agent-harness/plugin-projects/ChangeRequestProvider";
import { ForgeErrorCode } from "@agent-harness/plugin-projects/ForgeAdapter";
import type { IssueTracker } from "@agent-harness/plugin-projects/IssueTracker";
import type { IssueRef, IssueSummary, RepoRef, TrackerSource } from "@agent-harness/plugin-projects/ProviderTypes";

export interface IChangeRequestFixture {
  readonly provider: ChangeRequestProvider;
  readonly repo: RepoRef;
  readonly knownNumber: number;
  readonly missingNumber: number;
  /** Switches the provider to report "unavailable". */
  readonly makeUnavailable: () => void;
}

export interface IIssueTrackerFixture {
  readonly provider: IssueTracker;
  readonly source: TrackerSource;
  /** Needs at least 3 issues matching the default query. */
  readonly knownRef: IssueRef;
  readonly missingRef: IssueRef;
  readonly makeUnavailable: () => void;
}

const abortedSignal = (): AbortSignal => AbortSignal.abort(new Error("stop"));
const PROVIDER_IDS: readonly string[] = Object.values(ProviderId);

function expectCapabilities(provider: { readonly id: string; readonly capabilities: Record<string, boolean> }): void {
  expect(PROVIDER_IDS).toContain(provider.id);
  expect(Object.keys(provider.capabilities).sort()).toEqual([...PROVIDER_CAPABILITY_KEYS].sort());
  for (const key of PROVIDER_CAPABILITY_KEYS) expect(typeof provider.capabilities[key]).toBe("boolean");
}

/** Interface behavior only: nothing here depends on a provider's data source. */
export function runChangeRequestConformance(name: string, factory: () => IChangeRequestFixture): void {
  describe(`change request provider conformance: ${name}`, () => {
    test("declares an id and a full capability set", () => expectCapabilities(factory().provider));

    test("current returns a status value", async () => {
      const { provider, repo } = factory();
      expect((await provider.current(repo, new AbortController().signal)).status).toBe("ok");
    });

    test("unavailable is a value, not an exception", async () => {
      const f = factory();
      f.makeUnavailable();
      expect((await f.provider.current(f.repo, new AbortController().signal)).status).toBe("unavailable");
    });

    test("detail of an unknown number rejects with not_found", async () => {
      const f = factory();
      await expect(f.provider.detail(f.repo, f.missingNumber, new AbortController().signal)).rejects.toMatchObject({ code: ForgeErrorCode.NotFound });
    });

    test("detail of a known number has the PrDetail shape", async () => {
      const f = factory();
      const detail = await f.provider.detail(f.repo, f.knownNumber, new AbortController().signal);
      expect(detail.pr.number).toBe(f.knownNumber);
      expect(Array.isArray(detail.checks)).toBe(true);
      expect(Array.isArray(detail.threads)).toBe(true);
      expect(detail.stack === null || typeof detail.stack === "object").toBe(true);
      if (!f.provider.capabilities.stack) expect(detail.stack).toBeNull();
    });

    test("an aborted signal rejects with its reason", async () => {
      const f = factory();
      await expect(f.provider.current(f.repo, abortedSignal())).rejects.toThrow("stop");
      await expect(f.provider.detail(f.repo, f.knownNumber, abortedSignal())).rejects.toThrow("stop");
    });
  });
}

export function runIssueTrackerConformance(name: string, factory: () => IIssueTrackerFixture): void {
  describe(`issue tracker conformance: ${name}`, () => {
    test("declares an id and a full capability set", () => expectCapabilities(factory().provider));

    test("cursor paging round trip returns every item once", async () => {
      const { provider, source } = factory();
      const keys: string[] = [];
      let cursor: string | undefined;
      for (let guard = 0; guard < 50; guard += 1) {
        const result = await provider.list(source, { limit: 2, ...(cursor === undefined ? {} : { cursor }) }, new AbortController().signal);
        if (result.status !== "ok") throw new Error("expected ok");
        expect(result.page.items.length).toBeLessThanOrEqual(2);
        keys.push(...result.page.items.map((i: IssueSummary) => i.ref.key));
        cursor = result.page.nextCursor;
        if (cursor === undefined) break;
      }
      expect(keys.length).toBeGreaterThanOrEqual(3);
      expect(new Set(keys).size).toBe(keys.length);
    });

    test("ref shape: provider matches, id and key are non-empty", async () => {
      const { provider, source } = factory();
      const result = await provider.list(source, { limit: 5 }, new AbortController().signal);
      if (result.status !== "ok") throw new Error("expected ok");
      for (const item of result.page.items) {
        expect(item.ref.provider).toBe(provider.id);
        expect(item.ref.id.length).toBeGreaterThan(0);
        expect(item.ref.key.length).toBeGreaterThan(0);
      }
    });

    test("unavailable is a value, not an exception", async () => {
      const f = factory();
      f.makeUnavailable();
      expect((await f.provider.list(f.source, { limit: 5 }, new AbortController().signal)).status).toBe("unavailable");
    });

    test("get of an unknown issue rejects with not_found", async () => {
      const f = factory();
      await expect(f.provider.get(f.source, f.missingRef, new AbortController().signal)).rejects.toMatchObject({ code: ForgeErrorCode.NotFound });
    });

    test("get returns the requested ref", async () => {
      const f = factory();
      expect((await f.provider.get(f.source, f.knownRef, new AbortController().signal)).ref.key).toBe(f.knownRef.key);
    });

    test("comments page with a cursor round trip", async () => {
      const f = factory();
      const first = await f.provider.comments(f.source, f.knownRef, undefined, new AbortController().signal);
      expect(first.items.length).toBeGreaterThan(0);
      if (first.nextCursor !== undefined) expect((await f.provider.comments(f.source, f.knownRef, first.nextCursor, new AbortController().signal)).items.length).toBeGreaterThan(0);
    });

    test("an aborted signal rejects with its reason", async () => {
      const f = factory();
      await expect(f.provider.list(f.source, { limit: 5 }, abortedSignal())).rejects.toThrow("stop");
      await expect(f.provider.get(f.source, f.knownRef, abortedSignal())).rejects.toThrow("stop");
      await expect(f.provider.comments(f.source, f.knownRef, undefined, abortedSignal())).rejects.toThrow("stop");
    });
  });
}

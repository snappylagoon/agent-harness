import { describe, expect, test } from "bun:test";

import { AiErrorCode, BrowserAccessProfileMode, BrowserProfileErrorCode } from "@agent-harness/core";
import type { IHost } from "@agent-harness/host";
import { browserProfilesApplier, deleteBrowserProfile, getBrowserProfile, listBrowserProfiles, putBrowserProfile } from "@agent-harness/host/methods/BrowserProfiles";
import { HostVersions } from "@agent-harness/host/methods/Versions";
import { METHODS } from "@agent-harness/protocol/methods/index";
import { fresh } from "../db/support";

// Browser access profiles (docs/BROWSER_PROFILES.md): the four methods over a store, with a recording stand-in for the version history.

type Recorded = { readonly key: string; readonly content: Record<string, unknown> | null; readonly source: string };

function world(options: { readonly history?: "off" | "on" | "failing" } = {}) {
  const { uow } = fresh();
  const recorded: Recorded[] = [];
  const history = options.history ?? "on";
  const recorder = Object.create(HostVersions.prototype) as HostVersions;
  Object.defineProperty(recorder, "enabled", { value: history !== "off" });
  recorder.latestOf = () => null;
  recorder.recordFull = async (_kind, key, content, opts) => {
    if (history === "failing") throw new Error("store down");
    recorded.push({ key, content, source: opts.source });
    return { version: recorded.length, changed: true };
  };
  const host = {
    kernel: { root: { get: (name: string) => (name === "versions" ? recorder : undefined) } },
    withEnv: async <T>(work: (env: unknown) => PromiseLike<T>): Promise<T> => await work({ uow }),
  } as unknown as IHost;
  return { host, uow, recorded };
}

const code = (promise: Promise<unknown>) => promise.then(() => "none", (error: { code?: string }) => error.code);
const caller = { id: "ann" } as never;
const news = { caller, name: "News sites", mode: "deny_list", patterns: ["Example.com", " *.example.org "] };

describe("the methods", () => {
  test("put creates a profile with cleaned patterns, list and get (by id and by name) read it", async () => {
    const { host } = world();
    const { profile } = await putBrowserProfile(host, news);
    expect(profile).toMatchObject({ id: "news-sites", name: "News sites", mode: "deny_list", patterns: ["example.com", "*.example.org"] });
    expect(profile.revision).toMatch(/^[0-9a-f]{12}$/);
    expect((await listBrowserProfiles(host)).items.map((one) => one.id)).toEqual(["news-sites"]);
    expect((await getBrowserProfile(host, "news-sites")).profile).toEqual(profile);
    expect((await getBrowserProfile(host, "News sites")).profile).toEqual(profile);
  });

  test("a put with profile_id renames and keeps the id and the creation time", async () => {
    const { host } = world();
    const first = (await putBrowserProfile(host, news)).profile;
    const renamed = (await putBrowserProfile(host, { ...news, profileId: first.id, name: "Newspapers", mode: "allow_list" })).profile;
    expect(renamed).toMatchObject({ id: first.id, name: "Newspapers", mode: "allow_list", createdAt: first.createdAt });
    expect(renamed.revision).not.toBe(first.revision);
    expect((await listBrowserProfiles(host)).items).toHaveLength(1);
  });

  test("a name another profile holds is refused", async () => {
    const { host } = world();
    await putBrowserProfile(host, news);
    expect(await code(putBrowserProfile(host, { ...news, profileId: "other" }))).toBe(BrowserProfileErrorCode.NameTaken);
  });

  test.each([
    ["a scheme", ["https://example.com"]],
    ["a bare star", ["*"]],
    ["an IP address", ["10.0.0.1"]],
    ["a port", ["example.com:8080"]],
    ["an empty entry", [" "]],
    ["a single label", ["localhost"]],
    ["too long an entry", [`${"a".repeat(250)}.com`]],
    ["too many entries", Array.from({ length: 201 }, (_, index) => `h${index}.example.com`)],
  ])("%s is an invalid pattern", async (_what, patterns) => {
    const { host, uow } = world();
    expect(await code(putBrowserProfile(host, { ...news, patterns }))).toBe(BrowserProfileErrorCode.InvalidPattern);
    expect(await uow.browserProfiles.list()).toHaveLength(0);
  });

  test.each([
    ["an empty name", { name: "  " }],
    ["a name without a letter or digit", { name: "!!!" }],
    ["a name over 80 characters", { name: "n".repeat(81) }],
    ["a description over 300 characters", { description: "d".repeat(301) }],
    ["an unknown mode", { mode: "block_list" }],
  ])("%s is invalid input", async (_what, patch) => {
    const { host } = world();
    expect(await code(putBrowserProfile(host, { ...news, ...patch }))).toBe("invalid_input");
  });

  test("get and delete of a profile that is not there say so", async () => {
    const { host, recorded } = world();
    expect(await code(getBrowserProfile(host, "nope"))).toBe(BrowserProfileErrorCode.NotFound);
    expect(await code(deleteBrowserProfile(host, "nope", caller))).toBe(BrowserProfileErrorCode.NotFound);
    expect(recorded).toEqual([]);
  });

  test("delete removes the profile", async () => {
    const { host } = world();
    await putBrowserProfile(host, news);
    expect(await deleteBrowserProfile(host, "news-sites", caller)).toEqual({ removed: true });
    expect((await listBrowserProfiles(host)).items).toEqual([]);
  });

  test("the wire mode enum is the core enum", () => {
    const params = METHODS["browser_profiles.put"].params;
    for (const mode of Object.values(BrowserAccessProfileMode)) {
      expect(params.safeParse({ name: "x", mode, patterns: [] }).success).toBe(true);
    }
    expect(params.safeParse({ name: "x", mode: "other", patterns: [] }).success).toBe(false);
  });
});

describe("the version history", () => {
  const content = { name: "News sites", description: "", mode: "deny_list", patterns: ["example.com", "*.example.org"] };

  test("a put records the snapshot with its caller's source", async () => {
    const { host, recorded } = world();
    await putBrowserProfile(host, news);
    expect(recorded).toEqual([{ key: "news-sites", content, source: "api" }]);
  });

  test("a delete records the content and then a tombstone, before the row goes", async () => {
    const { host, recorded } = world();
    await putBrowserProfile(host, news);
    recorded.length = 0;
    await deleteBrowserProfile(host, "news-sites", caller);
    expect(recorded.map((one) => one.content)).toEqual([content, null]);
  });

  test("a history that fails refuses the delete and keeps the profile", async () => {
    const { host } = world({ history: "failing" });
    await putBrowserProfile(host, news);
    expect(await code(deleteBrowserProfile(host, "news-sites", caller))).toBe(AiErrorCode.VersionRecordFailed);
    expect((await listBrowserProfiles(host)).items).toHaveLength(1);
  });

  test("a host with no history still writes and deletes", async () => {
    const { host, recorded } = world({ history: "off" });
    await putBrowserProfile(host, news);
    await deleteBrowserProfile(host, "news-sites", caller);
    expect(recorded).toEqual([]);
  });

  test("the applier restores content through the write path, refuses a bad one, and a tombstone deletes", async () => {
    const { host } = world();
    const applier = browserProfilesApplier(host);
    const context = { latestHash: null } as never;
    await applier.apply("news-sites", content, context);
    expect((await getBrowserProfile(host, "news-sites")).profile).toMatchObject({ name: "News sites", patterns: content.patterns });
    expect(await code(applier.apply("news-sites", { ...content, patterns: ["https://x.com"] }, context))).toBe(BrowserProfileErrorCode.InvalidPattern);
    await applier.apply("news-sites", null, context);
    expect((await listBrowserProfiles(host)).items).toEqual([]);
  });
});

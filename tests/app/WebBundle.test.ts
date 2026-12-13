import { describe, expect, test } from "bun:test";

import {
  BUNDLE_FAILED_KEY,
  BUNDLE_LOADING_KEY,
  bundleUrl,
  checkBundle,
  decideBundle,
  failedBundleVersions,
  markLoading,
  markReady,
  parseBundleInfo,
} from "@agent-harness/app/sidecar/WebBundle";
import type { BundleInfo, FetchLike, MarkerStore } from "@agent-harness/app/sidecar/WebBundle";

const URL_ = "http://127.0.0.1:5000";
const versioned = (version: string): BundleInfo => ({ source: "versioned", version });
const bundled: BundleInfo = { source: "bundled", version: null };

function memoryStore(): MarkerStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (key) => map.get(key) ?? null, setItem: (key, value) => void map.set(key, value), removeItem: (key) => void map.delete(key) };
}

const answer = (ok: boolean, body: unknown): FetchLike => async () => ({ ok, json: async () => body });
const input = (fetchFn: FetchLike, store = memoryStore()) => ({ sidecarUrl: URL_, running: "bundled", fetchFn, store, setTimer: () => 0, clearTimer: () => undefined });

describe("parseBundleInfo", () => {
  test.each([
    [{ source: "versioned", version: "abc" }, versioned("abc")],
    [{ source: "bundled", version: null }, bundled],
    [{ source: "versioned", version: "" }, bundled],
    [{ source: "versioned" }, bundled],
    [null, bundled],
    ["x", bundled],
  ])("%j", (value, expected) => {
    expect(parseBundleInfo(value)).toEqual(expected);
  });
});

describe("decideBundle", () => {
  test.each([
    ["bundled answer", bundled, "bundled", [], false],
    ["same version", versioned("v1"), "v1", [], false],
    ["failed version", versioned("v2"), "bundled", ["v2"], false],
    ["new version", versioned("v2"), "bundled", [], true],
    ["another failed version", versioned("v2"), "v1", ["v3"], true],
  ])("%s", (_name, info, running, failedVersions, loads) => {
    const decision = decideBundle({ running, info, failedVersions, sidecarUrl: URL_ });
    expect(decision.action).toBe(loads ? "load" : "stay");
  });

  test("the load url is the served index", () => {
    expect(decideBundle({ running: "bundled", info: versioned("v2"), failedVersions: [], sidecarUrl: `${URL_}/` })).toEqual({ action: "load", url: bundleUrl(URL_), version: "v2" });
    expect(bundleUrl(URL_)).toBe(`${URL_}/app-bundle/index.html`);
  });
});

describe("markers", () => {
  test("a version that never became ready is a failure at the next start", () => {
    const store = memoryStore();
    markLoading(store, "v2");
    expect(failedBundleVersions(store, "bundled")).toEqual(["v2"]);
    expect(store.map.has(BUNDLE_LOADING_KEY)).toBe(false);
    expect(failedBundleVersions(store, "bundled")).toEqual(["v2"]);
  });

  test("the running version is not a failure while it loads", () => {
    const store = memoryStore();
    markLoading(store, "v2");
    expect(failedBundleVersions(store, "v2")).toEqual([]);
  });

  test("ready clears the loading marker and a recorded failure", () => {
    const store = memoryStore();
    store.setItem(BUNDLE_FAILED_KEY, "v2,v3");
    markLoading(store, "v2");
    markReady(store, "v2");
    expect(store.map.has(BUNDLE_LOADING_KEY)).toBe(false);
    expect(store.getItem(BUNDLE_FAILED_KEY)).toBe("v3");
  });
});

describe("checkBundle", () => {
  test("200 with a new version loads it", async () => {
    expect((await checkBundle(input(answer(true, { source: "versioned", version: "v2" })))).action).toBe("load");
  });

  test("200 bundled stays", async () => {
    expect((await checkBundle(input(answer(true, { source: "bundled", version: null })))).action).toBe("stay");
  });

  test("404 stays", async () => {
    expect((await checkBundle(input(answer(false, null)))).action).toBe("stay");
  });

  test("a network error stays", async () => {
    const fail: FetchLike = async () => {
      throw new Error("down");
    };
    expect((await checkBundle(input(fail))).action).toBe("stay");
  });

  test("a timeout aborts the request and stays", async () => {
    let fire: () => void = () => undefined;
    const hang: FetchLike = (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    const pending = checkBundle({ ...input(hang), setTimer: (run) => ((fire = run), 1) });
    fire();
    expect((await pending).action).toBe("stay");
  });

  test("a version that never became ready is skipped", async () => {
    const store = memoryStore();
    markLoading(store, "v2");
    expect((await checkBundle(input(answer(true, { source: "versioned", version: "v2" }), store))).action).toBe("stay");
  });
});

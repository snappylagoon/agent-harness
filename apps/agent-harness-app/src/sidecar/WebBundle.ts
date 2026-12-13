// The app web bundle served by the sidecar (docs/SELF_EDIT.md, "App web bundle (T2)"). After the sidecar is ready the app asks which bundle is
// active; a newer versioned one replaces the page by a reload, a bundle that never reported `ready` is remembered and the next start stays on
// the bundled one. Pure: fetch, the clock and the marker store are arguments. Never throws: any failure means "stay on the bundled one".

import { WEB_BUNDLE_PATH_PREFIX, WEB_BUNDLE_VERSION_PATH } from "@agent-harness/client-sdk";

declare const __APP_BUNDLE_VERSION__: string | undefined;

/** What this page was built as: the vite `define` (`bundled` when unset, as in tests and development). */
export const BUILD_BUNDLE_VERSION: string = typeof __APP_BUNDLE_VERSION__ === "string" ? __APP_BUNDLE_VERSION__ : "bundled";

export const BUNDLE_CHECK_TIMEOUT_MS = 3000;
export const BUNDLE_LOADING_KEY = "agent-harness.bundle-loading";
export const BUNDLE_FAILED_KEY = "agent-harness.bundle-failed";

export type BundleInfo = { readonly source: "versioned" | "bundled"; readonly version: string | null };
export type BundleDecision = { readonly action: "stay" } | { readonly action: "load"; readonly url: string; readonly version: string };

/** `sessionStorage`-shaped. */
export type MarkerStore = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** Tolerant: `bundled` (the shipped page) on anything that is not a versioned answer with a version. */
export function parseBundleInfo(value: unknown): BundleInfo {
  const body = value as { source?: unknown; version?: unknown } | null;
  if (body !== null && typeof body === "object" && body.source === "versioned" && typeof body.version === "string" && body.version !== "") {
    return { source: "versioned", version: body.version };
  }
  return { source: "bundled", version: null };
}

export function bundleUrl(sidecarUrl: string): string {
  return `${sidecarUrl.replace(/\/+$/, "")}${WEB_BUNDLE_PATH_PREFIX}index.html`;
}

export function decideBundle(input: { running: string; info: BundleInfo; failedVersions: readonly string[]; sidecarUrl: string }): BundleDecision {
  const { running, info, failedVersions, sidecarUrl } = input;
  if (info.source !== "versioned" || info.version === null || info.version === running || failedVersions.includes(info.version)) {
    return { action: "stay" };
  }
  return { action: "load", url: bundleUrl(sidecarUrl), version: info.version };
}

function failedOf(store: MarkerStore): string[] {
  return (store.getItem(BUNDLE_FAILED_KEY) ?? "").split(",").filter((entry) => entry !== "");
}

/** Versions that did not load: the recorded ones, and one still marked loading (it never reached ready). Moves the latter to the record. */
export function failedBundleVersions(store: MarkerStore, running: string): string[] {
  const failed = failedOf(store);
  const loading = store.getItem(BUNDLE_LOADING_KEY);
  // a page that is itself the loading version and is running now has not failed yet: `markReady` clears it
  if (loading !== null && loading !== running && !failed.includes(loading)) {
    failed.push(loading);
    store.setItem(BUNDLE_FAILED_KEY, failed.join(","));
    store.removeItem(BUNDLE_LOADING_KEY);
  }
  return failed;
}

export function markLoading(store: MarkerStore, version: string): void {
  store.setItem(BUNDLE_LOADING_KEY, version);
}

/** The page reached ready: the loading marker is cleared (and the version is no longer a failure). */
export function markReady(store: MarkerStore, version: string): void {
  if (store.getItem(BUNDLE_LOADING_KEY) === version) {
    store.removeItem(BUNDLE_LOADING_KEY);
  }
  const rest = failedOf(store).filter((entry) => entry !== version);
  if (rest.length === 0) {
    store.removeItem(BUNDLE_FAILED_KEY);
  } else {
    store.setItem(BUNDLE_FAILED_KEY, rest.join(","));
  }
}

export async function checkBundle(input: {
  sidecarUrl: string;
  running: string;
  fetchFn: FetchLike;
  store: MarkerStore;
  timeoutMs?: number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): Promise<BundleDecision> {
  const { sidecarUrl, running, fetchFn, store } = input;
  const setTimer = input.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer = input.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const controller = new AbortController();
  const timer = setTimer(() => controller.abort(), input.timeoutMs ?? BUNDLE_CHECK_TIMEOUT_MS);
  try {
    const failedVersions = failedBundleVersions(store, running);
    const response = await fetchFn(`${sidecarUrl.replace(/\/+$/, "")}${WEB_BUNDLE_VERSION_PATH}`, { signal: controller.signal });
    if (!response.ok) {
      return { action: "stay" };
    }
    return decideBundle({ running, info: parseBundleInfo(await response.json()), failedVersions, sidecarUrl });
  } catch {
    return { action: "stay" };
  } finally {
    clearTimer(timer);
  }
}

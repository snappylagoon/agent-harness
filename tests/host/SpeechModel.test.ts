import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { SpeechModelState } from "@agent-harness/core/Speech";
import { WHISPER_TINY } from "@agent-harness/host/speech/Catalogue";
import type { ModelEntry } from "@agent-harness/host/speech/Catalogue";
import { ModelManager } from "@agent-harness/host/speech/ModelManager";
import { DownloadEventKind, DownloadFailure, initialDownload, reduceDownload } from "@agent-harness/host/speech/ModelDownloadState";
import type { DownloadEvent, DownloadState } from "@agent-harness/host/speech/ModelDownloadState";

const K = DownloadEventKind;
const none = { phase: SpeechModelState.NotDownloaded, attempt: 0 } as const;
const downloading = { phase: SpeechModelState.Downloading, attempt: 1, percent: 40 } as const;
const ready = { phase: SpeechModelState.Ready, attempt: 1 } as const;
const failed = { phase: SpeechModelState.Failed, attempt: 1, reason: DownloadFailure.Network } as const;

describe("download reducer", () => {
  test.each<{ name: string; from: DownloadState; event: DownloadEvent; to: DownloadState }>([
    { name: "download from nothing", from: none, event: { kind: K.Download }, to: { phase: SpeechModelState.Downloading, attempt: 1, percent: 0 } },
    { name: "download while downloading is ignored", from: downloading, event: { kind: K.Download }, to: downloading },
    { name: "retry after a failure starts a new attempt", from: failed, event: { kind: K.Retry }, to: { phase: SpeechModelState.Downloading, attempt: 2, percent: 0 } },
    { name: "retry when not failed is ignored", from: ready, event: { kind: K.Retry }, to: ready },
    { name: "cancel", from: downloading, event: { kind: K.Cancel }, to: { phase: SpeechModelState.NotDownloaded, attempt: 1 } },
    { name: "progress only goes up", from: downloading, event: { kind: K.Progress, attempt: 1, percent: 10 }, to: downloading },
    { name: "progress raises", from: downloading, event: { kind: K.Progress, attempt: 1, percent: 70 }, to: { ...downloading, percent: 70 } },
    { name: "stale progress is ignored", from: { ...downloading, attempt: 2 }, event: { kind: K.Progress, attempt: 1, percent: 90 }, to: { ...downloading, attempt: 2 } },
    { name: "completed", from: downloading, event: { kind: K.Completed, attempt: 1 }, to: ready },
    { name: "stale completed is ignored", from: { ...downloading, attempt: 2 }, event: { kind: K.Completed, attempt: 1 }, to: { ...downloading, attempt: 2 } },
    { name: "failed", from: downloading, event: { kind: K.Failed, attempt: 1, reason: DownloadFailure.Network }, to: failed },
    { name: "found a verified file", from: none, event: { kind: K.Found }, to: { phase: SpeechModelState.Ready, attempt: 0 } },
    { name: "remove a ready model", from: ready, event: { kind: K.Remove }, to: { phase: SpeechModelState.NotDownloaded, attempt: 1 } },
  ])("$name", ({ from, event, to }) => {
    expect(reduceDownload(from, event)).toEqual(to);
  });

  test("an ignored event returns the same object", () => {
    expect(reduceDownload(initialDownload, { kind: K.Cancel })).toBe(initialDownload);
  });
});

// The manager downloads a tiny pinned file through a fake fetch: no network.
const BODY = new TextEncoder().encode("a tiny pretend model");
const entryOf = (body: Uint8Array<ArrayBuffer>, over: Partial<ModelEntry> = {}): ModelEntry => ({
  ...WHISPER_TINY,
  url: "https://example.test/model.gguf",
  sizeBytes: body.length,
  sha256: createHash("sha256").update(body).digest("hex"),
  ...over,
});
const answer = (body: Uint8Array<ArrayBuffer>, status = 200): typeof fetch => (async () => new Response(body, { status })) as unknown as typeof fetch;

describe("ModelManager", () => {
  const dirs: string[] = [];
  const dataDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "speech-model-"));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("no consent: refused and nothing is fetched", () => {
    let fetched = 0;
    const manager = new ModelManager({ dataDir: dataDir(), entry: entryOf(BODY), fetch: (async () => { fetched += 1; return new Response(BODY); }) as unknown as typeof fetch });
    expect(() => manager.download(false)).toThrow(expect.objectContaining({ code: AiErrorCode.SpeechConsentRequired }));
    expect(fetched).toBe(0);
    expect(manager.status().state).toBe(SpeechModelState.NotDownloaded);
  });

  test("a good download is renamed into <data>/speech/models/<revision>/ and ready", async () => {
    const dir = dataDir();
    const manager = new ModelManager({ dataDir: dir, entry: entryOf(BODY), fetch: answer(BODY) });
    expect(manager.download(true).state).toBe(SpeechModelState.Downloading);
    await manager.idle();
    expect(manager.status()).toEqual({ state: SpeechModelState.Ready, percent: null, error: null, reason: null });
    expect(manager.modelPath()).toBe(join(dir, "speech", "models", WHISPER_TINY.revision, WHISPER_TINY.fileName));
    expect(readdirSync(join(dir, "speech", "models", WHISPER_TINY.revision))).toEqual([WHISPER_TINY.fileName]);
  });

  test("a ready file on disk is found by a new manager", async () => {
    const dir = dataDir();
    const first = new ModelManager({ dataDir: dir, entry: entryOf(BODY), fetch: answer(BODY) });
    first.download(true);
    await first.idle();
    expect(new ModelManager({ dataDir: dir, entry: entryOf(BODY) }).status().state).toBe(SpeechModelState.Ready);
  });

  test.each([
    { name: "wrong size", entry: entryOf(BODY, { sizeBytes: BODY.length + 5 }), fetch: answer(BODY), reason: DownloadFailure.Checksum },
    { name: "more bytes than pinned", entry: entryOf(BODY, { sizeBytes: 3 }), fetch: answer(BODY), reason: DownloadFailure.Checksum },
    { name: "wrong sha256", entry: entryOf(BODY, { sha256: "0".repeat(64) }), fetch: answer(BODY), reason: DownloadFailure.Checksum },
    { name: "http error", entry: entryOf(BODY), fetch: answer(BODY, 404), reason: DownloadFailure.Network },
    { name: "network down", entry: entryOf(BODY), fetch: (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch, reason: DownloadFailure.Network },
  ])("$name fails with no file left", async ({ entry, fetch, reason }) => {
    const dir = dataDir();
    const manager = new ModelManager({ dataDir: dir, entry, fetch });
    manager.download(true);
    await manager.idle();
    expect(manager.status()).toEqual({ state: SpeechModelState.Failed, percent: null, error: AiErrorCode.SpeechDownloadFailed, reason });
    expect(manager.failure).toBe(reason);
    expect(manager.modelPath()).toBeNull();
    expect(existsSync(join(dir, "speech", "models", WHISPER_TINY.revision, WHISPER_TINY.fileName))).toBe(false);
    expect(readdirSync(join(dir, "speech", "models", WHISPER_TINY.revision))).toEqual([]);
  });

  test("cancel stops the download and removes the partial file", async () => {
    const dir = dataDir();
    const slow: typeof fetch = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))) as unknown as typeof fetch;
    const manager = new ModelManager({ dataDir: dir, entry: entryOf(BODY), fetch: slow });
    manager.download(true);
    expect(manager.cancel().state).toBe(SpeechModelState.NotDownloaded);
    await manager.idle();
    expect(manager.status().state).toBe(SpeechModelState.NotDownloaded);
    expect(readdirSync(join(dir, "speech", "models", WHISPER_TINY.revision))).toEqual([]);
  });

  test("retry after a failure starts a new attempt and the model becomes ready", async () => {
    let calls = 0;
    const flaky = (async () => {
      calls += 1;
      return calls === 1 ? new Response(BODY, { status: 500 }) : new Response(BODY);
    }) as unknown as typeof fetch;
    const manager = new ModelManager({ dataDir: dataDir(), entry: entryOf(BODY), fetch: flaky });
    manager.download(true);
    await manager.idle();
    expect(manager.status().state).toBe(SpeechModelState.Failed);
    manager.download(true);
    await manager.idle();
    expect(manager.status().state).toBe(SpeechModelState.Ready);
    expect(calls).toBe(2);
  });

  test("an aborted first attempt cannot spoil the second", async () => {
    let calls = 0;
    const second = ((_url: string, init?: RequestInit) => {
      calls += 1;
      return calls === 1
        ? new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))
        : Promise.resolve(new Response(BODY));
    }) as unknown as typeof fetch;
    const manager = new ModelManager({ dataDir: dataDir(), entry: entryOf(BODY), fetch: second });
    manager.download(true);
    manager.cancel();
    manager.download(true);
    await manager.idle();
    expect(manager.status().state).toBe(SpeechModelState.Ready);
  });

  test("the pinned entry is the spike's", () => {
    expect(WHISPER_TINY.sizeBytes).toBe(45_981_088);
    expect(WHISPER_TINY.sha256).toMatch(/^325b9c79[0-9a-f]+706834$/);
    expect(WHISPER_TINY.sha256).toHaveLength(64);
  });
});

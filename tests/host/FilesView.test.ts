import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode, FILE_VIEW_DEFAULT_BYTES, FILE_VIEW_MAX_BYTES, LineEnding } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import type { IHost } from "@agent-harness/host";
import { filesView } from "@agent-harness/host/methods/FilesView";

// `files.view`: the text of one file inside the granted folders; roots and refusals as `files.tree`. The host is the members the method reads.

const caller = { id: "ann" } as unknown as AiCaller;
let base: string;
let work: string;
let outside: string;
let linked = false;

const host = { sessionWorkspace: async () => ({ path: work, exists: true }), workspaceFoldersFile: null, listProjectRepos: async () => [] } as unknown as IHost;
const view = (path: string, maxBytes?: number) => filesView(host, { caller, sessionId: "s", path, maxBytes });
const put = (name: string, data: string | Buffer) => {
  writeFileSync(join(work, name), data);
  return join(work, name);
};

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "ah-view-"));
  work = join(base, "work");
  outside = join(base, "outside");
  mkdirSync(join(work, "dir"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, "o.txt"), "o");
  try {
    symlinkSync(outside, join(work, "out"), process.platform === "win32" ? "junction" : "dir");
    linked = true;
  } catch {
    linked = false;
  }
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("files.view", () => {
  test("a file answers its text, size and modified time", async () => {
    const path = put("a.txt", "héllo\n");
    const out = await view(path);
    expect(out).toEqual({ path, content: "héllo\n", size: 7, mtimeMs: statSync(path).mtimeMs, truncated: false, encoding: "utf8", bom: false, lineEnding: LineEnding.Lf });
  });

  test.each<[string, () => string]>([
    ["a parent escape", () => join(work, "..", "outside", "o.txt")],
    ["a file not granted", () => join(outside, "o.txt")],
    ["a link out", () => join(work, "out", "o.txt")],
    ["a folder", () => join(work, "dir")],
    ["a path that is not there", () => join(work, "nope.txt")],
  ])("%s is refused path_not_granted", async (name, path) => {
    if (name === "a link out" && !linked) {
      console.warn("SKIP: this OS could not make a link without privilege");
      return;
    }
    await expect(view(path())).rejects.toMatchObject({ code: AiErrorCode.PathNotGranted });
  });

  test("a NUL byte in the first bytes is refused binary_file", async () => {
    await expect(view(put("b.bin", Buffer.from([65, 0, 66])))).rejects.toMatchObject({ code: AiErrorCode.BinaryFile });
  });

  test("over the cap is refused file_too_large with the size, never content", async () => {
    const path = put("big.txt", "x".repeat(100));
    const error = await view(path, 50).catch((one) => one);
    expect(error).toMatchObject({ code: AiErrorCode.FileTooLarge, detail: { size: 100, maxBytes: 50 } });
    expect(JSON.stringify(error.detail)).not.toContain("xxx");
  });

  test.each<[string, number | undefined, number, boolean]>([
    ["the default cap", undefined, FILE_VIEW_DEFAULT_BYTES + 1, false],
    ["a raised cap", FILE_VIEW_DEFAULT_BYTES * 2, FILE_VIEW_DEFAULT_BYTES + 1, true],
    ["a cap over the maximum is clamped", FILE_VIEW_MAX_BYTES * 2, FILE_VIEW_MAX_BYTES + 1, false],
  ])("%s", async (_name, maxBytes, size, ok) => {
    const path = put("cap.txt", "x".repeat(size));
    if (ok) {
      expect((await view(path, maxBytes)).size).toBe(size);
    } else {
      await expect(view(path, maxBytes)).rejects.toMatchObject({ code: AiErrorCode.FileTooLarge });
    }
  });

  test("a BOM is stripped and reported", async () => {
    const out = await view(put("bom.txt", "\uFEFFhi"));
    expect(out).toMatchObject({ content: "hi", bom: true, size: 5 });
  });

  test.each<[string, string, string]>([
    ["no newline", "a", LineEnding.Lf],
    ["lf", "a\nb\n", LineEnding.Lf],
    ["crlf", "a\r\nb\r\n", LineEnding.Crlf],
    ["mixed", "a\r\nb\nc", LineEnding.Mixed],
  ])("line endings: %s", async (_name, text, expected) => {
    const out = await view(put("le.txt", text));
    expect(out).toMatchObject({ content: text, lineEnding: expected });
  });
});

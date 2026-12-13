import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { WEB_BUNDLE_PATH_PREFIX, WEB_BUNDLE_VERSION_PATH } from "@agent-harness/protocol";
import { WEB_ACTIVE_FILE, parseWebPointer, resolveWebBundle, serveWebBundle } from "@agent-harness/api";
import type { WebIo } from "@agent-harness/api";

import { cleanup, startServer } from "./Support";

// The versioned web bundle of the app (docs/SELF_EDIT.md): pointer, folder choice, the routes, and the live server.

const ROOT = "/root";
const files = (entries: Record<string, string>): WebIo => ({
  readText: (path) => entries[path.replaceAll("\\", "/")] ?? null,
  isFile: (path) => path.replaceAll("\\", "/") in entries,
});
const pointer = (version: string, prev: string | null = null): string => JSON.stringify({ version, prev });

describe("parseWebPointer", () => {
  const table: readonly (readonly [label: string, text: string, expected: unknown])[] = [
    ["valid", pointer("v2", "v1"), { version: "v2", prev: "v1" }],
    ["no prev", '{"version":"1.2.3"}', { version: "1.2.3", prev: null }],
    ["a prev that would traverse is dropped", pointer("v2", "../x"), { version: "v2", prev: null }],
    ["junk", "not json", null],
    ["no version", "{}", null],
    ["a version with a slash", pointer("a/b"), null],
    ["a dotdot version", pointer(".."), null],
  ];
  test.each(table)("%s", (_label, text, expected) => expect(parseWebPointer(text)).toEqual(expected as ReturnType<typeof parseWebPointer>));
});

describe("resolveWebBundle", () => {
  const table: readonly (readonly [label: string, entries: Record<string, string>, expected: unknown])[] = [
    ["the active folder", { [`${ROOT}/${WEB_ACTIVE_FILE}`]: pointer("v2", "v1"), [`${ROOT}/v2/index.html`]: "x", [`${ROOT}/v1/index.html`]: "x" }, { source: "versioned", version: "v2" }],
    ["the active folder is missing: the previous one", { [`${ROOT}/${WEB_ACTIVE_FILE}`]: pointer("v2", "v1"), [`${ROOT}/v1/index.html`]: "x" }, { source: "versioned", version: "v1" }],
    ["both missing", { [`${ROOT}/${WEB_ACTIVE_FILE}`]: pointer("v2", "v1") }, { source: "bundled" }],
    ["no pointer", {}, { source: "bundled" }],
  ];
  test.each(table)("%s", (_label, entries, expected) => expect(resolveWebBundle(ROOT, files(entries))).toMatchObject(expected as object));
});

describe("serveWebBundle", () => {
  const io = files({ [`${ROOT}/${WEB_ACTIVE_FILE}`]: pointer("v1"), [`${ROOT}/v1/index.html`]: "<html>", [`${ROOT}/v1/assets/app.js`]: "x" });
  // a plain object: `new Request` would fold a dot segment away before the server sees it, and a raw client need not
  const get = (path: string, method = "GET") => ({ method, url: `http://x${path}` }) as Request;

  test("the version route", async () => {
    const response = serveWebBundle(get(WEB_BUNDLE_VERSION_PATH), ROOT, io);
    expect(await response.json()).toEqual({ source: "versioned", version: "v1" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  const refused: readonly (readonly [label: string, path: string, status: number])[] = [
    ["dotdot (the URL parser folds it: never a file)", `${WEB_BUNDLE_PATH_PREFIX}../secret`, 404],
    ["encoded dotdot (folded too)", `${WEB_BUNDLE_PATH_PREFIX}%2e%2e/secret`, 404],
    ["backslash", `${WEB_BUNDLE_PATH_PREFIX}..%5Csecret`, 400],
    ["absolute", `${WEB_BUNDLE_PATH_PREFIX}%2Fetc/passwd`, 400],
    ["drive letter", `${WEB_BUNDLE_PATH_PREFIX}C:/x`, 400],
    ["missing file", `${WEB_BUNDLE_PATH_PREFIX}nope.js`, 404],
  ];
  test.each(refused)("refuses %s", (_label, path, status) => expect(serveWebBundle(get(path), ROOT, io).status).toBe(status));

  test("bundled: files 404, the version says bundled, other verbs 405", async () => {
    expect(serveWebBundle(get(`${WEB_BUNDLE_PATH_PREFIX}index.html`), undefined, io).status).toBe(404);
    expect(await serveWebBundle(get(WEB_BUNDLE_VERSION_PATH), undefined, io).json()).toEqual({ source: "bundled", version: null });
    expect(serveWebBundle(get(WEB_BUNDLE_VERSION_PATH, "POST"), ROOT, io).status).toBe(405);
  });
});

describe("over HTTP", () => {
  const roots: string[] = [];
  afterAll(async () => {
    await cleanup();
    for (const root of roots) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("serves the active version, and a pointer change is live on the next request", async () => {
    const root = mkdtempSync(join(tmpdir(), "web-"));
    roots.push(root);
    for (const version of ["v1", "v2"]) {
      mkdirSync(join(root, version, "assets"), { recursive: true });
      writeFileSync(join(root, version, "index.html"), `<html>${version}</html>`);
      writeFileSync(join(root, version, "assets", "app.js"), `// ${version}`);
    }
    const running = await startServer({}, { webBundleDir: root });
    writeFileSync(join(root, WEB_ACTIVE_FILE), pointer("v1"));
    const version = async () => (await (await fetch(`${running.url}${WEB_BUNDLE_VERSION_PATH}`)).json()) as { version: string | null };
    expect((await version()).version).toBe("v1");
    const page = await fetch(`${running.url}${WEB_BUNDLE_PATH_PREFIX}index.html`);
    expect([page.status, page.headers.get("content-type"), await page.text()]).toEqual([200, "text/html; charset=utf-8", "<html>v1</html>"]);
    expect((await fetch(`${running.url}${WEB_BUNDLE_PATH_PREFIX}assets/app.js`)).headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    writeFileSync(join(root, WEB_ACTIVE_FILE), pointer("v2", "v1"));
    expect((await version()).version).toBe("v2");
    expect(await (await fetch(`${running.url}${WEB_BUNDLE_PATH_PREFIX}`)).text()).toBe("<html>v2</html>");
  }, 30_000);
});

import { readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";

import { WEB_BUNDLE_PATH_PREFIX, WEB_BUNDLE_VERSION_PATH } from "@agent-harness/protocol";

// The versioned web bundle of the app (docs/SELF_EDIT.md): `<root>/web-active.json` names the active folder `<root>/<version>/` (and the
// previous one); the server serves its files so the app can load a newer UI than the one it shipped with. Read on every request: a
// pointer change is live without a restart.

export const WEB_ACTIVE_FILE = "web-active.json";
const INDEX = "index.html";
const VERSION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

export type WebPointer = { readonly version: string; readonly prev: string | null };
export type WebBundle = { readonly source: "versioned"; readonly version: string; readonly dir: string } | { readonly source: "bundled" };

/** The file reads of this module, injectable. */
export type WebIo = { readonly readText: (path: string) => string | null; readonly isFile: (path: string) => boolean };

export const nodeWebIo: WebIo = {
  readText: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  },
  isFile: (path) => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
};

function validVersion(value: unknown): value is string {
  return typeof value === "string" && VERSION_PATTERN.test(value) && value !== "." && value !== "..";
}

/** Tolerant: null on anything that is not a pointer with a safe version name; a bad `prev` is dropped. */
export function parseWebPointer(text: string): WebPointer | null {
  try {
    const value = JSON.parse(text) as { version?: unknown; prev?: unknown } | null;
    if (value === null || typeof value !== "object" || !validVersion(value.version)) {
      return null;
    }
    return { version: value.version, prev: validVersion(value.prev) ? value.prev : null };
  } catch {
    return null;
  }
}

/** The active folder: the pointer's version when it has an index.html, else the previous one, else the bundle the app shipped with. */
export function resolveWebBundle(root: string, io: WebIo = nodeWebIo): WebBundle {
  const text = io.readText(join(root, WEB_ACTIVE_FILE));
  const pointer = text === null ? null : parseWebPointer(text);
  if (pointer === null) {
    return { source: "bundled" };
  }
  for (const version of [pointer.version, pointer.prev]) {
    if (version !== null && io.isFile(join(root, version, INDEX))) {
      return { source: "versioned", version, dir: join(root, version) };
    }
  }
  return { source: "bundled" };
}

const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

function plain(status: number, text: string): Response {
  return new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}

/** `GET|HEAD /app-bundle/version` and `/app-bundle/<file>`, from the folder the pointer names now. `root` undefined: only the bundled answer. */
export function serveWebBundle(request: Request, root: string | undefined, io: WebIo = nodeWebIo): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return plain(405, "method not allowed");
  }
  const bundle: WebBundle = root === undefined ? { source: "bundled" } : resolveWebBundle(root, io);
  const path = new URL(request.url).pathname;
  if (path === WEB_BUNDLE_VERSION_PATH) {
    const body = JSON.stringify({ source: bundle.source, version: bundle.source === "versioned" ? bundle.version : null });
    return new Response(request.method === "HEAD" ? null : body, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  }
  if (bundle.source === "bundled") {
    return plain(404, "no versioned web bundle");
  }
  let relative: string;
  try {
    relative = decodeURIComponent(path.slice(WEB_BUNDLE_PATH_PREFIX.length));
  } catch {
    return plain(400, "bad path");
  }
  if (relative === "") {
    relative = INDEX;
  }
  if (relative.includes("\\") || relative.includes("\0") || relative.startsWith("/") || /^[A-Za-z]:/.test(relative) || relative.split("/").includes("..")) {
    return plain(400, "bad path");
  }
  const base = resolve(bundle.dir);
  const file = resolve(base, relative);
  if (!file.startsWith(base + sep) || !io.isFile(file)) {
    return plain(404, "not found");
  }
  const headers: Record<string, string> = { "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream" };
  if (relative === INDEX) {
    headers["cache-control"] = "no-store";
  }
  if (request.method === "HEAD") {
    return new Response(null, { headers });
  }
  return new Response(Bun.file(file), { headers });
}

export function isWebBundlePath(path: string): boolean {
  return path === WEB_BUNDLE_VERSION_PATH || path.startsWith(WEB_BUNDLE_PATH_PREFIX) || path === WEB_BUNDLE_PATH_PREFIX.slice(0, -1);
}

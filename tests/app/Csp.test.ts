import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { UI_ORIGIN_OTHER, UI_ORIGIN_WINDOWS, UI_SCHEME, uiOriginFor } from "@agent-harness/app/modules/UiOrigin";

// The Content-Security-Policy of the desktop app (src-tauri/tauri.conf.json). Plugin modules load from the `agh-ui` scheme (docs/UI_PLUGINS.md,
// "Code modules"); only img-src additionally permits owned blob previews; script/connect boundaries remain narrow.

const conf = JSON.parse(readFileSync(new URL(`../../apps/${HARNESS_NAME}-app/src-tauri/tauri.conf.json`, import.meta.url), "utf8")) as {
  app: { security: { csp: string; devCsp: string } };
};

function directives(policy: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of policy.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) map.set(name, sources.join(" "));
  }
  return map;
}

const release = directives(conf.app.security.csp);
const ORIGINS = `${UI_SCHEME}: ${UI_ORIGIN_WINDOWS}`;

const FRAME_SRC = "http://127.0.0.1:* http://localhost:*";

describe("the release CSP", () => {
  test("frame-src is the two loopback hosts over http and nothing else (the Browser pane, docs/specs/DOCK_WORKSPACE_PLAN.md section 7)", () => {
    expect(release.get("frame-src")).toBe(FRAME_SRC);
  });

  test("script-src is self plus the two module origins", () => {
    expect(release.get("script-src")).toBe(`'self' ${ORIGINS}`);
  });

  test("style-src is self, inline styles and the two module origins", () => {
    expect(release.get("style-src")).toBe(`'self' 'unsafe-inline' ${ORIGINS}`);
  });

  test("the other directives are unchanged", () => {
    expect(release.get("default-src")).toBe("'self'");
    expect(release.get("img-src")).toBe("'self' data: blob:");
    expect(release.get("connect-src")).toBe("'self' ipc: http://ipc.localhost http://127.0.0.1:* ws://127.0.0.1:*");
    expect([...release.keys()].sort()).toEqual(["connect-src", "default-src", "frame-src", "img-src", "script-src", "style-src"]);
  });

  test.each(["'unsafe-eval'", "blob:", "'unsafe-inline'"])("script-src does not allow %s", (source) => {
    expect(release.get("script-src")?.split(" ")).not.toContain(source);
  });

  test.each(["unsafe-eval"])("no directive contains %s", (source) => {
    for (const [name, value] of release) expect(`${name}: ${value}`).not.toContain(source);
  });

  test.each([["release",release],["dev",directives(conf.app.security.devCsp)]] as const)("%s confines blob URLs to images",(_name,policy)=>{
    expect([...policy].filter(([,value])=>value.split(" ").includes("blob:")).map(([name])=>name)).toEqual(["img-src"]);
  });

  test("the only wildcards are the loopback ports of connect-src and frame-src", () => {
    const wild = [...release].filter(([, value]) => value.includes("*")).map(([name]) => name);
    expect(wild.sort()).toEqual(["connect-src", "frame-src"]);
    expect(release.get("connect-src")?.split(" ").filter((s) => s.includes("*"))).toEqual(["http://127.0.0.1:*", "ws://127.0.0.1:*"]);
    expect(release.get("frame-src")?.split(" ").filter((s) => s.includes("*"))).toEqual(FRAME_SRC.split(" "));
  });
});

describe("the dev CSP", () => {
  test("allows the module origins in script-src and style-src", () => {
    const dev = directives(conf.app.security.devCsp);
    expect(dev.get("script-src")).toContain(ORIGINS);
    expect(dev.get("style-src")).toContain(ORIGINS);
  });

  test("frame-src is the same two loopback hosts, with no other scheme or host", () => {
    const dev = directives(conf.app.security.devCsp);
    expect(dev.get("frame-src")).toBe(FRAME_SRC);
    for (const source of [...FRAME_SRC.split(" ")]) expect(source).toMatch(/^http:\/\/(127\.0\.0\.1|localhost):\*$/);
  });
});

describe("uiOriginFor", () => {
  test.each([
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/120.0", UI_ORIGIN_WINDOWS],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15", UI_ORIGIN_OTHER],
    ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36", UI_ORIGIN_OTHER],
  ])("%s", (agent, origin) => {
    expect(uiOriginFor(agent)).toBe(origin);
  });
});

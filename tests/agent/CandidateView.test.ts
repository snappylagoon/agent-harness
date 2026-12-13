import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiToolFailure } from "@agent-harness/agent/tools/Local";
import { findBrowser, playwrightDriver, viewCandidate, viewUrl, ViewMode } from "@agent-harness/agent/tools/CandidateView";
import type { BrowserDriver, ViewInput, ViewTarget } from "@agent-harness/agent/tools/CandidateView";

// candidate_view over a fake browser driver: no real browser is started.

const base = mkdtempSync(join(tmpdir(), "ah-view-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const target: ViewTarget = { url: "http://127.0.0.1:5555", folder: base, worktree: base };
const input = (extra: Partial<ViewInput> = {}): ViewInput => ({ modes: [ViewMode.Console], waitMs: 0, width: 400, height: 300, ...extra });

type Fake = { driver: BrowserDriver; closed: () => number; opened: string[] };
function fake(behaviour: { gotoFails?: boolean; hang?: boolean } = {}): Fake {
  let closed = 0;
  const opened: string[] = [];
  const driver: BrowserDriver = {
    launch: async () => ({
      close: async () => {
        closed += 1;
      },
      newPage: async () => {
        let console: (line: { type: string; text: string }) => void = () => undefined;
        let pageError: (message: string) => void = () => undefined;
        return {
          onConsole: (listener) => (console = listener),
          onPageError: (listener) => (pageError = listener),
          goto: async (url) => {
            opened.push(url);
            if (behaviour.hang === true) {
              await new Promise(() => undefined);
            }
            if (behaviour.gotoFails === true) {
              throw new Error("net::ERR_CONNECTION_REFUSED");
            }
            console({ type: "log", text: "hello" });
            pageError("boom");
          },
          wait: async () => undefined,
          read: async (selector, kind) => `${kind}:${selector ?? "document"}`,
          screenshot: async (file) => writeFileSync(file, "png-bytes"),
        };
      },
    }),
  };
  return { driver, closed: () => closed, opened };
}

describe("candidate_view url rules", () => {
  test.each([
    ["the candidate's own url", undefined, "/x", "http://127.0.0.1:5555/x"],
    ["a localhost app_url", "http://localhost:5173", undefined, "http://localhost:5173/"],
  ])("opens %s", (_name, app, path, expected) => {
    expect(viewUrl(target.url, app, path)).toBe(expected);
  });

  test.each([
    ["a remote host", "https://example.com", undefined],
    ["https", "https://localhost:5173", undefined],
    ["credentials", "http://user:pw@localhost:5173", undefined],
    ["a path that names another host", "http://localhost:5173", "//evil.example/x"],
  ])("refuses %s as url_not_local", (_name, app, path) => {
    expect(() => viewUrl(target.url, app, path)).toThrow(/local|host|credentials/);
    try {
      viewUrl(target.url, app, path);
    } catch (error) {
      expect((error as AiToolFailure).error.code).toBe("url_not_local");
    }
  });
});

describe("candidate_view modes", () => {
  test("console answers the messages and page errors", async () => {
    const answer = JSON.parse(await viewCandidate(fake().driver, target, input()));
    expect(answer.console).toEqual(["[log] hello", "[pageerror] boom"]);
  });

  test.each([
    ["the whole page as text", undefined, "text:document"],
    ["a selector as html", "#app", "html:#app"],
  ])("dom answers %s", async (_name, selector, expected) => {
    const answer = JSON.parse(await viewCandidate(fake().driver, target, input({ modes: [ViewMode.Dom], ...(selector === undefined ? {} : { selector }) })));
    expect(answer.dom).toBe(expected);
  });

  test("screenshot writes a png in the candidate folder and answers path and size", async () => {
    const answer = JSON.parse(await viewCandidate(fake().driver, target, input({ modes: [ViewMode.Screenshot] })));
    expect(answer.screenshot.path.startsWith(base)).toBe(true);
    expect(existsSync(answer.screenshot.path)).toBe(true);
    expect(answer.screenshot.bytes).toBe(9);
  });

  test("save_to outside the worktree is refused", async () => {
    const run = viewCandidate(fake().driver, target, input({ modes: [ViewMode.Screenshot], saveTo: "../escape.png" }));
    await expect(run).rejects.toMatchObject({ error: { code: "outside_worktree" } });
  });
});

describe("candidate_view browser life", () => {
  test("closed after a load error", async () => {
    const one = fake({ gotoFails: true });
    await expect(viewCandidate(one.driver, target, input())).rejects.toMatchObject({ error: { code: "page_unreachable" } });
    expect(one.closed()).toBe(1);
  });

  test("closed after the overall timeout", async () => {
    const one = fake({ hang: true });
    await expect(viewCandidate(one.driver, target, input(), 100)).rejects.toMatchObject({ error: { code: "view_timeout" } });
    expect(one.closed()).toBe(1);
  });

  test("no browser installed is no_browser", async () => {
    await expect(playwrightDriver(() => null).launch()).rejects.toMatchObject({ error: { code: "no_browser" } });
  });

  test("findBrowser prefers AGH_BROWSER, then the platform paths", () => {
    expect(findBrowser({ AGH_BROWSER: "/b" }, "linux", (path) => path === "/b")).toBe("/b");
    expect(findBrowser({ AGH_BROWSER: "/missing" }, "linux", () => false)).toBeNull();
    expect(findBrowser({}, "linux", (path) => path === "/usr/bin/chromium")).toBe("/usr/bin/chromium");
  });
});

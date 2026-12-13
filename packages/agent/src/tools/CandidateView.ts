import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import { z } from "zod";

import { LocalUrlReason, localUrl, shown } from "@agent-harness/core";
import { AiToolAccess, AiToolErrorKind } from "./Contract";
import { BuiltinTool } from "./BuiltinNames";
import { AiToolFailure } from "./Local";
import type { LocalRuntime } from "./Local";

/**
 * `candidate_view(id, app_url?, path?, mode, selector?, wait_ms?, width?, height?, save_to?)`: the agent looks at a page of a candidate.
 *
 * The candidate's sidecar serves the API only (no web bundle), so the agent serves the app itself (for example `process_start` of the app dev
 * server in the worktree, pointed at the candidate url) and passes its address as `app_url`. The page is opened in a headless Edge or Chrome
 * that is already installed (env `AGH_BROWSER`, or the usual install paths; nothing is downloaded) through `playwright-core`; no browser:
 * `no_browser`. Only the candidate's own url or a `127.0.0.1` / `localhost` `app_url` is opened; the candidate token is in no url and no answer.
 */

export const VIEW_TIMEOUT_MS = 60_000;
const BODY_CHARS = 20_000;
const DEFAULT_WAIT_MS = 500;
const MAX_WAIT_MS = 30_000;

export const ViewMode = { Screenshot: "screenshot", Dom: "dom", Console: "console" } as const;
export type ViewModeName = (typeof ViewMode)[keyof typeof ViewMode];

export type ConsoleLine = { readonly type: string; readonly text: string };

/** One open page. A driver is a thin wrapper of a real browser; a test gives a fake. */
export type BrowserPage = {
  onConsole(listener: (line: ConsoleLine) => void): void;
  onPageError(listener: (message: string) => void): void;
  goto(url: string, timeoutMs: number): Promise<void>;
  wait(ms: number): Promise<void>;
  /** The outerHTML (`html`) or the innerText (`text`) of `selector`, or of the whole document without one. */
  read(selector: string | undefined, kind: "html" | "text"): Promise<string>;
  screenshot(file: string): Promise<void>;
};
export type BrowserSession = {
  newPage(size: { readonly width: number; readonly height: number }): Promise<BrowserPage>;
  close(): Promise<void>;
};
export type BrowserDriver = { launch(): Promise<BrowserSession> };

const candidatesOnWindows = (): string[] => {
  const roots = [process.env["PROGRAMFILES"], process.env["PROGRAMFILES(X86)"], process.env["LOCALAPPDATA"]].filter((one): one is string => !!one);
  return roots.flatMap((root) => [join(root, "Microsoft/Edge/Application/msedge.exe"), join(root, "Google/Chrome/Application/chrome.exe")]);
};
const BROWSER_PATHS: Readonly<Record<string, () => string[]>> = {
  win32: candidatesOnWindows,
  darwin: () => ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
  linux: () => ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"],
};

/** The browser to run: env `AGH_BROWSER`, else an installed Edge or Chrome; null when there is none. */
export function findBrowser(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform, exists: (path: string) => boolean = existsSync): string | null {
  const named = env["AGH_BROWSER"];
  if (named !== undefined && named !== "") {
    return exists(named) ? named : null;
  }
  return (BROWSER_PATHS[platform]?.() ?? []).find(exists) ?? null;
}

/** The real driver: `playwright-core` over an installed browser. */
export function playwrightDriver(find: () => string | null = findBrowser): BrowserDriver {
  return {
    async launch(): Promise<BrowserSession> {
      const executablePath = find();
      if (executablePath === null) {
        throw new AiToolFailure(AiToolErrorKind.Target, "no_browser", "no Edge or Chrome was found: install Microsoft Edge or Google Chrome, or set AGH_BROWSER to the path of one (a browser is never downloaded)");
      }
      // the compiled sidecar does not embed playwright-core (scripts/BuildSidecar.ts): the import then fails and the tool says so
      const loaded = await import("playwright-core").catch(() => null);
      if (loaded === null) {
        throw new AiToolFailure(AiToolErrorKind.Target, "no_browser_driver", "playwright-core is not available in this build: run candidate_view from an engine started from a source checkout");
      }
      const { chromium } = loaded;
      const browser = await chromium.launch({ executablePath, headless: true });
      return {
        async newPage(size) {
          const page = await browser.newPage({ viewport: size });
          return {
            onConsole: (listener) => page.on("console", (message) => listener({ type: message.type(), text: message.text() })),
            onPageError: (listener) => page.on("pageerror", (error) => listener(error.message)),
            goto: async (url, timeoutMs) => {
              await page.goto(url, { timeout: timeoutMs, waitUntil: "load" });
            },
            wait: (ms) => page.waitForTimeout(ms),
            read: async (selector, kind) => {
              const target = page.locator(selector ?? "html").first();
              return kind === "html" ? target.evaluate((node) => (node as { readonly outerHTML: string }).outerHTML) : target.innerText();
            },
            screenshot: async (file) => {
              await page.screenshot({ path: file });
            },
          };
        },
        close: () => browser.close(),
      };
    },
  };
}

/** What the tool needs of a candidate: its url, its temp folder and the worktree it was built from. */
export type ViewTarget = { readonly url: string; readonly folder: string; readonly worktree: string };

/** The url to open: the candidate's own, or a local `app_url`, plus `path` (which can not leave that origin). */
export function viewUrl(candidateUrl: string, appUrl: string | undefined, path: string | undefined): string {
  const checked = localUrl(appUrl ?? candidateUrl);
  if (!checked.ok) {
    if (checked.reason === LocalUrlReason.NotAUrl) {
      throw new AiToolFailure(AiToolErrorKind.Input, "bad_url", `'${appUrl}' is not a url`);
    }
    if (checked.reason === LocalUrlReason.HasCredentials) {
      throw new AiToolFailure(AiToolErrorKind.Denied, "url_not_local", "a url with credentials is not opened");
    }
    throw new AiToolFailure(AiToolErrorKind.Denied, "url_not_local", "candidate_view opens only the candidate's own url or an http://127.0.0.1 or http://localhost app_url");
  }
  const base = checked.url;
  const target = new URL(path ?? "/", base);
  if (target.origin !== base.origin) {
    throw new AiToolFailure(AiToolErrorKind.Denied, "url_not_local", "`path` must stay on the same host");
  }
  return target.href;
}

function savePath(target: ViewTarget, saveTo: string | undefined): string {
  if (saveTo === undefined) {
    return join(target.folder, `view-${Date.now()}.png`);
  }
  const file = resolve(target.worktree, saveTo);
  const inside = relative(resolve(target.worktree), file);
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
    throw new AiToolFailure(AiToolErrorKind.Denied, "outside_worktree", "`save_to` must be a file inside the candidate's worktree");
  }
  return file;
}

export type ViewInput = {
  readonly modes: readonly ViewModeName[];
  readonly appUrl?: string;
  readonly path?: string;
  readonly selector?: string;
  readonly waitMs: number;
  readonly width: number;
  readonly height: number;
  readonly saveTo?: string;
};

/** Open the page, collect what the modes ask, always close the browser; the whole run ends within `timeoutMs`. */
export async function viewCandidate(driver: BrowserDriver, target: ViewTarget, input: ViewInput, timeoutMs: number = VIEW_TIMEOUT_MS): Promise<string> {
  const url = viewUrl(target.url, input.appUrl, input.path);
  const file = input.modes.includes(ViewMode.Screenshot) ? savePath(target, input.saveTo) : null;
  let session: BrowserSession | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = async (): Promise<string> => {
    session = await driver.launch();
    const page = await session.newPage({ width: input.width, height: input.height });
    const lines: ConsoleLine[] = [];
    page.onConsole((line) => lines.push(line));
    page.onPageError((message) => lines.push({ type: "pageerror", text: message }));
    try {
      await page.goto(url, timeoutMs);
    } catch (error) {
      throw new AiToolFailure(AiToolErrorKind.Transport, "page_unreachable", `${url} did not load: ${error instanceof Error ? error.message : String(error)}`, { retryable: true });
    }
    await page.wait(input.waitMs);
    const answer: Record<string, unknown> = { url };
    if (input.modes.includes(ViewMode.Dom)) {
      const text = await page.read(input.selector, input.selector === undefined ? "text" : "html");
      answer["dom"] = shown(text, BODY_CHARS);
    }
    if (file !== null) {
      mkdirSync(dirname(file), { recursive: true });
      await page.screenshot(file);
      answer["screenshot"] = { path: file, bytes: existsSync(file) ? statSync(file).size : 0, width: input.width, height: input.height };
    }
    if (input.modes.includes(ViewMode.Console)) {
      answer["console"] = lines.map((line) => `[${line.type}] ${line.text}`).slice(0, 200);
    }
    return JSON.stringify(answer, null, 2);
  };
  try {
    return await Promise.race([
      run(),
      new Promise<never>((_, fail) => {
        timer = setTimeout(() => fail(new AiToolFailure(AiToolErrorKind.Transport, "view_timeout", `the view took longer than ${Math.round(timeoutMs / 1000)} s`, { retryable: true })), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    // `session` is set by `run`, which can still be running after a timeout.
    await (session as BrowserSession | null)?.close().catch(() => undefined);
  }
}

export type CandidateViewOptions = {
  readonly driver?: BrowserDriver;
  readonly timeoutMs?: number;
};

/** Register `candidate_view`; `targetOf` resolves a handle of this session (another session gets `not_found`). */
export function registerCandidateView(
  runtime: LocalRuntime,
  targetOf: (conversationId: string | null, id: string) => ViewTarget,
  options: CandidateViewOptions,
  serving: ReadonlySet<string>,
): void {
  if (!serving.has(BuiltinTool.CandidateView)) {
    return;
  }
  const driver = options.driver ?? playwrightDriver();
  const mode = z.enum([ViewMode.Screenshot, ViewMode.Dom, ViewMode.Console]);
  const input = z.object({
    id: z.string().min(1),
    app_url: z.string().optional(),
    path: z.string().optional(),
    mode: z.union([mode, z.array(mode).min(1)]).default(ViewMode.Screenshot),
    selector: z.string().optional(),
    wait_ms: z.number().int().min(0).max(MAX_WAIT_MS).default(DEFAULT_WAIT_MS),
    width: z.number().int().min(100).max(4000).default(1280),
    height: z.number().int().min(100).max(4000).default(800),
    save_to: z.string().optional(),
  });
  runtime.tool({
    name: BuiltinTool.CandidateView,
    description:
      "Look at a page of a candidate in a headless Edge or Chrome that is installed (never downloaded): `mode` is `screenshot` (a PNG in the candidate's temp folder, or `save_to` inside the worktree; answers its path and size), " +
      "`dom` (the innerText of the page, or the outerHTML of `selector`) or `console` (console messages and page errors during the load and `wait_ms`); a list of modes does several at once. " +
      "The candidate serves the API only, so serve the app yourself (for example `process_start` of the app dev server in the worktree, pointed at the candidate url) and pass its address as `app_url`; " +
      "only `http://127.0.0.1` and `http://localhost` are opened. No browser: `no_browser`. A person approves each call.",
    input,
    access: AiToolAccess.Delete,
    timeoutSeconds: Math.ceil((options.timeoutMs ?? VIEW_TIMEOUT_MS) / 1000) + 10,
    run: (args, context) =>
      viewCandidate(
        driver,
        targetOf(context.conversationId, args.id),
        {
          modes: ([] as ViewModeName[]).concat(args.mode),
          waitMs: args.wait_ms,
          width: args.width,
          height: args.height,
          ...(args.app_url === undefined ? {} : { appUrl: args.app_url }),
          ...(args.path === undefined ? {} : { path: args.path }),
          ...(args.selector === undefined ? {} : { selector: args.selector }),
          ...(args.save_to === undefined ? {} : { saveTo: args.save_to }),
        },
        options.timeoutMs ?? VIEW_TIMEOUT_MS,
      ),
  });
}

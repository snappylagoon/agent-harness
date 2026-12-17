// Launch the real desktop app (WebView2 on Windows) with a clean data folder and attach Playwright over CDP.
//
// STATUS: BLOCKED for every normal build. The app exe is started with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<free port>, but the
// shell refuses WEBVIEW2 loader overrides in every normal start (release, debug and `tauri dev` alike): src-tauri/src/lib.rs exits with code 2 and
// "Managed desktop browser environment refused" (browser/automation_profile.rs). That is by design; no bypass may be added. So `startDesktop` throws
// a clear error when the app exits before the CDP endpoint answers. The specs written for UI Automation (PluginData, scripts/BrowserLive.ts) are the
// supported way to drive the managed app: see `managedDesktopExe` and docs/WEBVIEW2_TESTS.md.
//
// The shell reads AGENT_HARNESS_DATA_DIR, AGENT_HARNESS_PLUGINS and AGENT_HARNESS_WORKSPACES_DIR through its `launch_overrides` command
// (src-tauri/src/lib.rs); the other folders (ui, ui-plugins, traces...) are derived from the data folder by src/native/Tauri.ts.
//
// Fallback, not implemented: tauri-driver + msedgedriver (WebDriver). It cannot run addInitScript or the
// Playwright locators, so the specs would need a thin WebDriver adapter.
import { mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { chromium } from "playwright-core";
import type { Browser, BrowserContext, Page } from "playwright-core";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { freePort } from "./Ports";
import { cleanupAll, killTree, startProcess, waitFor } from "./Process";

const REPO = resolve(import.meta.dir, "..", "..", "..");
const TARGET = join(REPO, "apps", `${HARNESS_NAME}-app`, "src-tauri", "target");
export const BUILD_HINT = `the desktop app is not built: run \`bun run app:sidecar\` then \`bun run app:desktop:build\` (a release build of apps/${HARNESS_NAME}-app/src-tauri); note that the shell refuses the CDP attach in every normal build, see docs/WEBVIEW2_TESTS.md`;
export const MANAGED_BUILD_HINT = `the managed desktop app is not built: run \`bun run app:desktop:local:build\` (a debug --no-bundle build of apps/${HARNESS_NAME}-app/src-tauri)`;

/**
 * The built app exe (release first, then debug), or null when neither exists. Release first: the debug exe that `tauri dev` leaves in
 * `target/debug` loads `devUrl` (http://localhost:1420) and shows "localhost refused to connect" when no dev server runs.
 * Finding an exe does not mean the CDP attach works: the shell refuses the WEBVIEW2 overrides in every normal build (see the header).
 */
export function desktopExe(target: string = TARGET): string | null {
  for (const kind of ["release", "debug"]) {
    const path = join(target, kind, `${HARNESS_NAME}-app.exe`);
    if (existsSync(path)) {
      return path;
    }
  }
  return null;
}

/** The exe of `bun run app:desktop:local:build` (target/debug), or null when it is not built. The UI Automation specs drive this one. */
export function managedDesktopExe(target: string = TARGET): string | null {
  const path = join(target, "debug", `${HARNESS_NAME}-app.exe`);
  return existsSync(path) ? path : null;
}

export type DesktopOptions = {
  /** A short name of the scenario: part of the run folder name and of the log lines. */
  readonly scenario: string;
  /** The plugins file the app runs on (a copy of config/plugins.desktop.yaml the run edited). */
  readonly plugins: string;
  /** Use this folder as the app data folder (a second launch on the same data, to prove survival); default a clean one in the run folder. */
  readonly dataDir?: string;
  /** Extra environment for the app (for example AGENT_HARNESS_SAFE_MODE=1, AGENT_HARNESS_WORKSPACE_FOLDERS). */
  readonly env?: Record<string, string>;
  readonly startTimeoutMs?: number;
};

export type Desktop = {
  readonly page: Page;
  readonly browserContext: BrowserContext;
  readonly runDir: string;
  readonly dataDir: string;
  readonly workspacesDir: string;
  /** Close the connection and stop the app, its WebView2 processes and its sidecar. */
  stop(): Promise<void>;
};

export async function startDesktop(options: DesktopOptions): Promise<Desktop> {
  const exe = desktopExe();
  if (exe === null) {
    throw new Error(BUILD_HINT);
  }
  const id = Math.random().toString(36).slice(2, 8);
  const runDir = join(tmpdir(), `agh-e2e-${id}`);
  const dataDir = options.dataDir ?? join(runDir, "data");
  const workspacesDir = join(runDir, "workspaces");
  for (const dir of [dataDir, join(dataDir, "ui"), join(dataDir, "ui-plugins"), workspacesDir, join(runDir, "webview")]) {
    mkdirSync(dir, { recursive: true });
  }
  const port = await freePort();
  const app = startProcess(`app-${options.scenario}`, exe, [], {
    runDir,
    cwd: runDir,
    env: {
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
      WEBVIEW2_USER_DATA_FOLDER: join(runDir, "webview"),
      AGENT_HARNESS_DATA_DIR: dataDir,
      AGENT_HARNESS_PLUGINS: options.plugins,
      AGENT_HARNESS_UI_DIR: join(dataDir, "ui"),
      AGENT_HARNESS_UI_PLUGINS_DIR: join(dataDir, "ui-plugins"),
      // the compiled sidecar has no source tree: the SDK's template and build script are read from the checkout
      AGENT_HARNESS_UI_SDK_DIR: join(REPO, "packages", "ui-sdk"),
      AGENT_HARNESS_WORKSPACES_DIR: workspacesDir,
      ...options.env,
    },
  });
  console.log(`desktop[${options.scenario}]: pid ${app.pid}, cdp port ${port}, run folder ${runDir}`);
  let browser: Browser | null = null;
  try {
    const timeout = options.startTimeoutMs ?? 90_000;
    let exitCode: number | null = null;
    app.child.once("exit", (code) => {
      exitCode = code ?? -1;
    });
    // the wait ends early (true) when the app exits: the shell refuses the WEBVIEW2 overrides and exits 2
    await waitFor(async () => exitCode !== null || (await fetch(`http://127.0.0.1:${port}/json/version`)).ok, timeout, `cdp endpoint of ${options.scenario} on port ${port}`);
    if (exitCode !== null) {
      throw new Error(
        `the desktop app of ${options.scenario} exited (code ${exitCode}) before its CDP endpoint answered. The shell refuses WEBVIEW2 loader overrides in every normal start ` +
          `(exit 2, "Managed desktop browser environment refused"), so no CDP route into the managed app exists. The specs written for UI Automation ` +
          `(PluginData) are the supported way: see docs/WEBVIEW2_TESTS.md. App log: ${app.logFile}`,
      );
    }
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 30_000 });
    const browserContext = browser.contexts()[0];
    if (browserContext === undefined) {
      throw new Error("the app has no browser context");
    }
    const page = await waitFor(() => browserContext.pages()[0], 30_000, `app window of ${options.scenario}`);
    await page.waitForLoadState("domcontentloaded");
    const attached = browser;
    return {
      page,
      browserContext,
      runDir,
      dataDir,
      workspacesDir,
      async stop() {
        await attached.close().catch(() => undefined);
        killTree(app.pid);
        cleanupAll();
      },
    };
  } catch (error) {
    await browser?.close().catch(() => undefined);
    cleanupAll();
    throw error;
  }
}

import { mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { chromium } from "playwright-core";
import type { Browser, BrowserContext, Page } from "playwright-core";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { resolveSdkRoot } from "../../../scripts/PluginSdkPaths";
import { freePort } from "./Ports";
import { cleanupAll, killTree, startProcess, waitFor } from "./Process";

const REPO = resolve(import.meta.dir, "..", "..", "..");
const TARGET = join(REPO, "apps", `${HARNESS_NAME}-app`, "src-tauri", "target");
export const BUILD_HINT = `the desktop app is not built: run \`bun run app:sidecar\` then \`bun run app:desktop:build\` (a release build of apps/${HARNESS_NAME}-app/src-tauri); note that the shell refuses the CDP attach in every normal build, see docs/WEBVIEW2_TESTS.md`;
export const MANAGED_BUILD_HINT = `the managed desktop app is not built: run \`bun run agha:build:windows:local\` (a debug --no-bundle build of apps/${HARNESS_NAME}-app/src-tauri)`;

export function desktopExe(target: string = TARGET): string | null {
  for (const kind of ["release", "debug"]) {
    const path = join(target, kind, `${HARNESS_NAME}-app.exe`);
    if (existsSync(path)) {
      return path;
    }
  }
  return null;
}

export function managedDesktopExe(target: string = TARGET): string | null {
  const path = join(target, "debug", `${HARNESS_NAME}-app.exe`);
  return existsSync(path) ? path : null;
}

export function uiSdkDir(root: string = REPO): string {
  return resolveSdkRoot("ui", root);
}

export type DesktopOptions = {
  readonly scenario: string;
  readonly plugins: string;
  readonly dataDir?: string;
  readonly env?: Record<string, string>;
  readonly startTimeoutMs?: number;
};

export type Desktop = {
  readonly page: Page;
  readonly browserContext: BrowserContext;
  readonly runDir: string;
  readonly dataDir: string;
  readonly workspacesDir: string;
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
      AGENT_HARNESS_UI_SDK_DIR: uiSdkDir(),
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

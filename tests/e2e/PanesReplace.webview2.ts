// Replaceable panes (plan docs/specs/DOCK_WORKSPACE_PLAN.md, D8.3), live: a real agent builds a plugin pane that replaces the built-in browser pane, a person approves the install,
// and the pane that was open at an address now shows the plugin. Safe mode and turning the plugin off bring the built-in browser back with the address kept. The one hook given to
// the model is a visible label, to tell the plugin's pane from the built-in one.
import { join } from "node:path";

import type { Page } from "playwright-core";

import { assertLoop, connect, installed, manifestOnDisk, openProjectChat, runLiveSpec, toolRecords, trail, waitActive } from "./Live";
import { AUTHOR_TOOLS, assert, launch, newRun } from "./Steps";
import { waitFor } from "./support/Index";

const LABEL = "e2e-browser";
const REQUEST = `Make a plugin pane that replaces the built-in browser pane of the dock (an app.pane module with replaces "browser"). It must show a small visible label "${LABEL}" and the address the pane has.`;
const SAFE_MODE = "AGENT_HARNESS_SAFE_MODE";

const builtIn = (page: Page) => page.locator("[data-browser-pane='true']");
const address = (page: Page) => builtIn(page).first().getByRole("textbox", { name: "Address" });
const label = (page: Page) => page.getByText(LABEL, { exact: false }).first();
const box = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true }).first();

async function openBrowserPane(page: Page): Promise<void> {
  await page.keyboard.press("Control+K");
  await page.getByRole("dialog", { name: "Command palette" }).getByText("Open browser pane", { exact: true }).click();
  await address(page).waitFor({ state: "visible", timeout: 30_000 });
}

// e2e-panes-replace-page: closed in the finally below.
const pages = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("<title>agh replace spec</title><h1>hello pane</h1>", { headers: { "content-type": "text/html; charset=utf-8" } }) });

try {
  await runLiveSpec("panes-replace", async (checks, live) => {
    const run = newRun("panes-replace");
    live.dumpTo = run.root;
    const url = `http://127.0.0.1:${pages.port}/ok`;
    let desktop = await launch("panes-replace", run, { fileTools: AUTHOR_TOOLS });
    let page = desktop.page;
    let app = await connect(page);
    let id = "";
    let session = "";

    /** The built-in browser pane is on screen at the pane's address, and the plugin's own body is not. */
    const builtInShowsAddress = async (): Promise<void> => {
      await builtIn(page).first().waitFor({ state: "visible", timeout: 60_000 });
      await waitFor(async () => ((await address(page).inputValue()) ?? "").includes(`127.0.0.1:${pages.port}`), 30_000, "the built-in browser pane shows the pane's address");
      assert.equal(await page.locator(`[data-ui-module="${id}"]`).count(), 0);
    };

    await checks.check("a browser pane is open at a loopback address", async () => {
      session = (await openProjectChat(page, app, live, run, "panes-replace-app")).chat;
      await openBrowserPane(page);
      await address(page).fill(url);
      await address(page).press("Enter");
      await waitFor(async () => (await page.locator("iframe[title='Browser page']").count()) >= 1, 30_000, "the page loads in the frame");
    });
    await checks.check("the agent builds, validates and installs the plugin pane, and a person approves the install", async () => {
      await box(page).fill(REQUEST);
      await page.getByRole("button", { name: "Send", exact: true }).click();
      const { result, asks } = await waitActive(page, app, live, "pane install", "Yes, keep it: make it active.");
      id = result.id;
      assert(manifestOnDisk(run, id), `no ui.plugin.json on disk for ${id}`);
      await assertLoop(app, asks);
    });
    await checks.check("the browser pane shows the plugin in place of the built-in browser, with the address kept", async () => {
      await label(page).waitFor({ state: "visible", timeout: 90_000 });
      await waitFor(async () => (await builtIn(page).count()) === 0, 30_000, "the built-in browser pane is gone");
      assert((await page.locator(`[data-ui-module="${id}"]`).count()) >= 1, "the plugin's own body is not on screen");
    });
    await checks.check("turning the plugin off brings the built-in browser back with the address kept", async () => {
      assert(id !== "", "check 2 installed no plugin, so there is nothing to turn off (an empty id is refused by ui.plugins.set_status)");
      await app.client.ui.plugins.setStatus({ id, status: "disabled" });
      await builtInShowsAddress();
    });
    await checks.check("safe mode shows the built-in browser although the plugin is active", async () => {
      assert(id !== "", "check 2 installed no plugin, so there is nothing to turn on (an empty id is refused by ui.plugins.set_status)");
      await app.client.ui.plugins.setStatus({ id, status: "active" });
      await label(page).waitFor({ state: "visible", timeout: 60_000 });
      const profile = join(desktop.runDir, "webview"); // the window keeps its storage (the saved layout) across the restart
      await desktop.stop();
      desktop = await launch("panes-replace-safe", run, { fileTools: AUTHOR_TOOLS, env: { [SAFE_MODE]: "1", WEBVIEW2_USER_DATA_FOLDER: profile } });
      page = desktop.page;
      app = await connect(page);
      assert.equal((await installed(app)).find((one) => one.id === id)?.status, "active");
      await page.evaluate(`location.hash = ${JSON.stringify(`#/sessions/${session}`)}`);
      // The saved layout holds the browser pane the first run opened: after the restart on the same data it is on screen by itself (nothing opens it here), safe mode shows the built-in.
      await page.locator("[data-pane-id]").first().waitFor({ state: "visible", timeout: 60_000 });
      await builtIn(page).first().waitFor({ state: "visible", timeout: 30_000 });
      await builtInShowsAddress();
    });
    console.log(`panes-replace: the agent did: ${await trail(app)}; ${(await toolRecords(app)).length} tool calls in the records`);
  });
} finally {
  pages.stop(true);
}

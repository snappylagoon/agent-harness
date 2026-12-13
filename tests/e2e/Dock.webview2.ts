// The dock of chat panes (plan docs/specs/DOCK_WORKSPACE_PLAN.md, D3), checked in the real desktop app. Deterministic: the flag is switched on in Settings, the sessions
// are made through the app's own client, the split is the palette command and the drop is a real pointer drag of a sidebar row onto a pane's edge. Only the check of two
// turns streaming at once needs a model (a scripted one would prove nothing about a provider's stream): it runs on `AGH_E2E_MODEL` (Haiku) and is skipped, with a
// printed note, when the variable is not set. The "+" menu of the header, the Tasks tab that closes with its chat, and the restart (the app opens on the chat it was left on, in the layout of its own project) are checked at the end; the last check restarts the app on the same data and the same window profile and finds the same panes and sessions.
import { join } from "node:path";
import type { Page } from "playwright-core";

import { connectClient } from "./Client";
import { assert, goTo, launch, liveModel, newRun, runSpec, sessionIdOf } from "./Steps";
import { waitFor } from "./support/Index";

const SETTLE_MS = 3_000; // the layout is written 500 ms after its last change; the window keeps its saved state in IndexedDB too (src/lib/PluginState.ts), which is on disk when written, so a kill after this keeps it (localStorage alone is committed by WebView2 on its own, minutes-long schedule)

const panes = (page: Page) => page.locator("[data-pane-id]");
const paneOf = (page: Page, sessionId: string) => page.locator(`[data-pane-session="${sessionId}"]`);
const sessionsShown = async (page: Page): Promise<string[]> => (await panes(page).evaluateAll((all) => all.map((one) => (one as { getAttribute(name: string): string | null }).getAttribute("data-pane-session") ?? ""))).sort();

async function palette(page: Page, command: string): Promise<void> {
  await page.keyboard.press("Control+K");
  await page.getByRole("dialog", { name: "Command palette" }).getByText(command, { exact: true }).click();
}

await runSpec("dock", async (checks) => {
  const run = newRun("dock");
  let desktop = await launch("dock", run);
  const profile = join(desktop.runDir, "webview"); // the window keeps its storage (the flag, the layout, the chat it was left on) across every restart below: the later launches are given this folder
  let page = desktop.page;
  let app = await connectClient(page);
  const model = liveModel();
  const made = [];
  for (const title of ["Dock one", "Dock two", "Dock three"]) {
    made.push((await app.client.sessions.create({ title, ...(model === "" ? {} : { labels: { model } }) })).session.id);
  }
  const [one, two, three] = made as [string, string, string];

  await checks.check("a chat shows as a pane (the dock is on by default)", async () => {
    await goTo(page, `#/sessions/${one}`);
    await panes(page).first().waitFor({ state: "visible", timeout: 30_000 });
    assert.deepEqual(await sessionsShown(page), [one]);
  });
  await checks.check("the split command makes a second pane and only one has focus", async () => {
    await palette(page, "Split right");
    await waitFor(async () => (await panes(page).count()) === 2, 30_000, "two panes");
    assert.equal(await page.locator('[data-pane-id][data-focused="true"]').count(), 1);
  });
  await checks.check("a second session opens beside and the address follows the focused pane", async () => {
    // The sessions were made through the client after the page loaded: the sidebar list follows the bus (session.created). When it has not by now, say so and
    // reload once (the layout and the address are kept), so the check below still proves the click; the printed note is the finding.
    const listed = async (): Promise<boolean> => (await page.getByRole("link", { name: "Dock two" }).count()) > 0;
    try {
      await waitFor(listed, 10_000, "the sidebar lists a session made through the client");
    } catch {
      console.log(`NOTE: the sidebar did not list "Dock two" 10 s after it was created (the list did not follow the bus); sidebar text: ${JSON.stringify(await page.locator("[data-sidebar]").first().innerText().catch(() => ""))}; reloading once`);
      await page.reload();
      await waitFor(async () => (await panes(page).count()) === 2, 30_000, "two panes after the reload");
    }
    await page.getByRole("link", { name: "Dock two" }).first().click();
    await waitFor(async () => (await sessionIdOf(page)) === two, 30_000, "the address of the second session");
    assert(await paneOf(page, two).count() >= 1, "no pane shows the second session");
  });
  if (model === "") {
    console.log("PENDING check: two turns streaming at once needs AGH_E2E_MODEL (a model of config/model_providers.yaml, Haiku); skipped");
  } else {
    await checks.check("two panes stream a turn each at the same time (live model)", async () => {
      await app.client.turns.start({ sessionId: one, message: "Count from 1 to 40, one number per line." });
      await app.client.turns.start({ sessionId: two, message: "Name 30 different fruits, one per line." });
      await paneOf(page, one).first().click(); // focus is only the keyboard: the other pane keeps streaming
      await waitFor(async () => /\b1\b[\s\S]*\b10\b/.test((await paneOf(page, one).first().innerText()) ?? ""), 120_000, "the first pane shows its numbers");
      await waitFor(async () => /apple|banana|orange|mango|pear/i.test((await paneOf(page, two).first().innerText()) ?? ""), 120_000, "the second pane shows its fruits");
    });
  }
  await checks.check("a sidebar row dragged onto the right edge of a pane opens its session there", async () => {
    const row = page.getByRole("link", { name: "Dock three" }).first();
    const target = paneOf(page, one).first();
    await target.waitFor({ state: "visible", timeout: 30_000 });
    const from = (await row.boundingBox())!;
    const to = (await target.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await page.mouse.move(to.x + to.width - 6, to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();
    await waitFor(async () => (await paneOf(page, three).count()) >= 1, 30_000, "a pane of the dropped session");
  });
  await checks.check("the + menu of the header opens a pane by keyboard: Enter on the button, a menu, Esc closes it, a click on Browser adds a browser pane", async () => {
    const plus = page.getByRole("button", { name: "Open a pane" }).first();
    await plus.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await menu.waitFor({ state: "visible", timeout: 10_000 });
    for (const name of ["New chat", "Agent session", "Terminal", "Browser", "Tasks"]) {
      assert(await menu.getByRole("menuitem", { name }).count() === 1, `the menu has no "${name}" row`);
    }
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden", timeout: 10_000 });
    await plus.click();
    await page.getByRole("menuitem", { name: "Browser" }).click();
    await waitFor(async () => (await page.locator("[data-browser-pane]").count()) >= 1, 30_000, "a browser pane");
  });
  await checks.check("closing a chat tab closes the Tasks tab that belongs to it", async () => {
    const lone = (await app.client.sessions.create({ title: "Dock lone" })).session.id;
    await goTo(page, `#/sessions/${lone}`);
    const tabs = page.getByRole("tab");
    await waitFor(async () => (await tabs.filter({ hasText: "Tasks" }).count()) >= 1, 30_000, "a Tasks tab for the chat");
    const closeMark = async (): Promise<void> => {
      await page.getByRole("tab", { name: "Dock lone" }).first().locator(".dv-default-tab-action").click();
    };
    await closeMark();
    await waitFor(async () => (await page.getByRole("tab", { name: "Dock lone" }).count()) === 0, 30_000, "the chat tab is gone");
    assert.equal(await page.locator(`[data-pane-id="tasks:${lone}"]`).count(), 0, "the Tasks pane of the closed chat is still there");
  });
  let shown: string[] = [];
  await checks.check("restarting the app on the same data restores the same panes and sessions", async () => {
    shown = await sessionsShown(page);
    assert(shown.includes(three) && shown.includes(two), `the panes before the restart: ${JSON.stringify(shown)}`);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    await desktop.stop();
    desktop = await launch("dock-again", run, { env: { WEBVIEW2_USER_DATA_FOLDER: profile } });
    page = desktop.page;
    app = await connectClient(page);
    // the app opens on a chat of its layout (no address given; the chat closed in the check before is not one), with the panes of its layout
    await waitFor(async () => shown.includes((await sessionIdOf(page)) ?? ""), 60_000, `the address of a chat the app was left on, one of ${JSON.stringify(shown)}`);
    await panes(page).first().waitFor({ state: "visible", timeout: 60_000 });
    await waitFor(async () => JSON.stringify(await sessionsShown(page)) === JSON.stringify(shown), 30_000, `the same panes as before: ${JSON.stringify(shown)}`);
  });
  await checks.check("after a restart a project chat opens in the layout of its own project, not the global one", async () => {
    const project = await app.client.projects.create({ name: "Dock project" });
    const mine = (await app.client.sessions.create({ title: "Dock project chat", project: project.id })).session.id;
    await goTo(page, `#/sessions/${mine}`);
    await waitFor(async () => (await page.locator("[data-dock-host]").getAttribute("data-dock-scope")) === "project", 30_000, "the dock of the project scope");
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    await desktop.stop();
    desktop = await launch("dock-project", run, { env: { WEBVIEW2_USER_DATA_FOLDER: profile } });
    page = desktop.page;
    await waitFor(async () => (await sessionIdOf(page)) === mine, 60_000, "the project chat the app was left on");
    await waitFor(async () => (await page.locator("[data-dock-host]").getAttribute("data-dock-scope")) === "project", 30_000, "the project layout, not the global one");
  });

  // --- graceful close (its own block): a quit the way the tray's Quit does it, then a relaunch with NO settle wait ---
  await checks.check("a graceful quit keeps the layout without the settle wait (flush on close)", async () => {
    const before = await panes(page).count(); // the project chat the last check left the app on, in its own layout
    await palette(page, "Split right");
    await waitFor(async () => (await panes(page).count()) === before + 1, 30_000, "one more pane after the split");
    const expected = await sessionsShown(page);
    // the tray's Quit path: the page's `quit-requested` listener flushes the layout, stops the sidecar and calls `quit`; a kill would skip all of it. Emitted from the page itself.
    await page.evaluate(`window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "quit-requested", payload: null })`).catch(() => undefined);
    const browser = desktop.browserContext.browser();
    await waitFor(() => browser === null || !browser.isConnected(), 30_000, "the app to exit after a graceful quit (the window's connection to close)");
    await desktop.stop(); // only to reap what is left; the quit already ended the app
    desktop = await launch("dock-graceful", run, { env: { WEBVIEW2_USER_DATA_FOLDER: profile } }); // no SETTLE_MS: the close itself wrote the layout
    page = desktop.page;
    app = await connectClient(page);
    await panes(page).first().waitFor({ state: "visible", timeout: 60_000 });
    await waitFor(async () => JSON.stringify(await sessionsShown(page)) === JSON.stringify(expected), 30_000, `the panes the window had when it quit: ${JSON.stringify(expected)}`);
  });
  await desktop.stop();
});

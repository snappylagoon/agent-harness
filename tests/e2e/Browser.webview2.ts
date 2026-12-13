// The browser pane of the dock (plan docs/specs/DOCK_WORKSPACE_PLAN.md, D6), checked in the real desktop app. Deterministic, no model: the flag is switched on in
// Settings, a session is made through the app's own client, and the pages come from a tiny loopback server this spec starts (the sidecar serves no tokenless HTML page,
// and a token must never be put in a URL). One route is a plain page, one sends `X-Frame-Options: DENY`. The iframe loads only http://127.0.0.1 and http://localhost.
import type { Page } from "playwright-core";

import { connectClient } from "./Client";
import { assert, goTo, launch, newRun, runSpec } from "./Steps";
import { waitFor } from "./support/Index";

const BLOCKED_TEXT = "This page does not allow embedding, or did not load";
const LOAD_WAIT_MS = 15_000; // the pane gives a page about 4 s before it shows the notice

const pane = (page: Page) => page.locator("[data-pane-id] [data-browser-pane='true']").first();
const address = (page: Page) => pane(page).getByRole("textbox", { name: "Address" });
const frame = (page: Page) => pane(page).locator("iframe[title='Browser page']");
const blocked = (page: Page) => pane(page).locator("[data-browser-blocked='true']");

async function palette(page: Page, command: string): Promise<void> {
  await page.keyboard.press("Control+K");
  await page.getByRole("dialog", { name: "Command palette" }).getByText(command, { exact: true }).click();
}

async function navigate(page: Page, url: string): Promise<void> {
  await address(page).fill(url);
  await address(page).press("Enter");
}

// e2e-browser-pages: closed in the finally below.
const pages = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname;
    const headers: Record<string, string> = { "content-type": "text/html; charset=utf-8" };
    if (path === "/denied") {
      headers["x-frame-options"] = "DENY";
      return new Response("<title>agh browser denied</title><h1>denied pane</h1>", { headers });
    }
    return new Response("<title>agh browser spec</title><h1>hello pane</h1>", { headers });
  },
});

try {
  await runSpec("browser", async (checks) => {
    const run = newRun("browser");
    const desktop = await launch("browser", run);
    const page = desktop.page;
    const app = await connectClient(page);
    const session = (await app.client.sessions.create({ title: "Browser pane" })).session.id;
    const okUrl = `http://127.0.0.1:${pages.port}/ok`;
    const deniedUrl = `http://127.0.0.1:${pages.port}/denied`;

    await checks.check("the palette command opens a browser pane", async () => {
      await goTo(page, `#/sessions/${session}`);
      await page.locator("[data-pane-id]").first().waitFor({ state: "visible", timeout: 30_000 });
      await palette(page, "Open browser pane");
      await pane(page).waitFor({ state: "visible", timeout: 30_000 });
      await address(page).waitFor({ state: "visible", timeout: 30_000 });
    });
    await checks.check("a loopback page typed in the address loads in the frame", async () => {
      await navigate(page, okUrl);
      await waitFor(async () => (await frame(page).getAttribute("src")) === okUrl, 30_000, "the frame takes the address");
      await page.frameLocator("[data-browser-pane='true'] iframe[title='Browser page']").getByText("hello pane").waitFor({ state: "visible", timeout: LOAD_WAIT_MS });
      assert.equal(await blocked(page).count(), 0, "the blocked notice shows for a page that loaded");
    });
    await checks.check("an external address is refused with an alert and never reaches the frame", async () => {
      await navigate(page, "https://example.com");
      await pane(page).locator("[role='alert']").waitFor({ state: "visible", timeout: 30_000 });
      assert.notEqual(await frame(page).getAttribute("src"), "https://example.com");
      assert.notEqual(await frame(page).getAttribute("src"), "https://example.com/");
    });
    await checks.check("a page that forbids framing shows the blocked notice", async () => {
      await navigate(page, deniedUrl);
      await blocked(page).waitFor({ state: "visible", timeout: LOAD_WAIT_MS });
      assert((await blocked(page).innerText()).includes(BLOCKED_TEXT), "the notice text");
    });
    await checks.check("the notice offers Open externally, enabled (not clicked: it would open a real browser)", async () => {
      const open = blocked(page).getByRole("button", { name: "Open externally" });
      await open.waitFor({ state: "visible", timeout: 30_000 });
      assert(await open.isEnabled(), "Open externally is disabled");
    });
    await desktop.stop();
  });
} finally {
  await pages.stop(true);
}

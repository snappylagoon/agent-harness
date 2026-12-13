// Proof 1 (plan 8.0), live: a real agent replaces the chat composer. The request is the owner's sentence with the one hook the page needs to tell the agent's composer from the
// built-in one (a visible label). Replaced means: the built-in composer's own parts (the permission selector) are gone and the label shows.
import type { Page } from "playwright-core";

import { assertLoop, connect, installed, manifestOnDisk, openProjectChat, runLiveSpec, toolRecords, trail, waitActive } from "./Live";
import { assert, launch, newRun, sessionIdOf } from "./Steps";
import { AUTHOR_TOOLS } from "./Steps";
import { waitFor } from "./support/Index";

const LABEL = "e2e-composer";
const REQUEST = `Replace the chat composer with your own composer plugin (it must keep a text box and a Send button that sends the message to the chat like the normal one, and show a small visible label "${LABEL}").`;
const SAFE_MODE = "AGENT_HARNESS_SAFE_MODE";

const builtIn = (page: Page) => page.locator('[data-slot="permission-selector"]');
const label = (page: Page) => page.getByText(LABEL, { exact: false }).first();
const box = (page: Page) => page.getByRole("textbox").first();

await runLiveSpec("composer", async (checks, live) => {
  const run = newRun("composer");
  live.dumpTo = run.root;
  let desktop = await launch("composer", run, { fileTools: AUTHOR_TOOLS });
  let page = desktop.page;
  let app = await connect(page);
  let id = "";
  let session = "";

  await checks.check("the agent builds, validates and installs the plugin, and a person approves the install", async () => {
    session = (await openProjectChat(page, app, live, run, "composer-app")).chat;
    await box(page).fill(REQUEST);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const { result, asks } = await waitActive(page, app, live, "composer install", "Yes, keep it: make it active.");
    id = result.id;
    assert(manifestOnDisk(run, id), `no ui.plugin.json on disk for ${id}`);
    await assertLoop(app, asks);
  });
  await checks.check("the plugin composer replaces the built-in one", async () => {
    await label(page).waitFor({ state: "visible", timeout: 90_000 });
    await waitFor(async () => (await builtIn(page).count()) === 0, 30_000, "the built-in composer's permission selector is gone");
    assert((await page.getByRole("textbox").count()) >= 1, "the plugin composer has no text box");
    assert((await page.getByRole("button", { name: /send/i }).count()) >= 1, "the plugin composer has no Send button");
  });
  await checks.check("a message typed in the plugin composer starts a turn", async () => {
    const text = "hello from the e2e plugin composer 4242";
    // The page may show a delegate's chat (the install step opens it): the message goes to the chat on screen, so read that one.
    const shown = (await sessionIdOf(page)) ?? session;
    await box(page).fill(text);
    await page.getByRole("button", { name: /send/i }).first().click();
    await waitFor(async () => JSON.stringify(await app.client.sessions.transcript({ sessionId: shown })).includes(text), 60_000, "the typed message is in the session records");
  });
  await checks.check("turning the plugin off brings the built-in composer back with the draft kept", async () => {
    assert(id !== "", "check 1 installed no plugin, so there is nothing to turn off (an empty id is refused by ui.plugins.set_status)");
    const draft = "an unsent draft 777";
    await box(page).fill(draft);
    await app.client.ui.plugins.setStatus({ id, status: "disabled" });
    await builtIn(page).first().waitFor({ state: "visible", timeout: 60_000 });
    assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), draft);
    // Not the label text: the chat on screen quotes the plugin's name too. The plugin's own box is what must be gone.
    assert.equal(await page.locator(`[data-ui-module="${id}"]`).count(), 0);
  });
  await checks.check("safe mode shows the built-in composer although the plugin is active", async () => {
    assert(id !== "", "check 1 installed no plugin, so there is nothing to turn on (an empty id is refused by ui.plugins.set_status)");
    await app.client.ui.plugins.setStatus({ id, status: "active" });
    await label(page).waitFor({ state: "visible", timeout: 60_000 });
    await desktop.stop();
    desktop = await launch("composer-safe", run, { fileTools: AUTHOR_TOOLS, env: { [SAFE_MODE]: "1" } });
    page = desktop.page;
    app = await connect(page);
    assert.equal((await installed(app)).find((one) => one.id === id)?.status, "active");
    await page.evaluate(`location.hash = ${JSON.stringify(`#/sessions/${session}`)}`);
    // the dock may show several chat panes (every one has a composer): the first is enough, and the session is one of the panes
    await builtIn(page).first().waitFor({ state: "visible", timeout: 60_000 });
    // Not the label text: the chat on screen quotes the plugin's name (the request is in the transcript). The plugin's own box is what must be absent.
    assert.equal(await page.locator(`[data-ui-module="${id}"]`).count(), 0);
    assert((await page.locator(`[data-pane-session="${session}"]`).count()) >= 1, "no pane shows the session");
  });
  console.log(`composer: the agent did: ${await trail(app)}; ${(await toolRecords(app)).length} tool calls in the records`);
});

// The deterministic loop checks of plan 8.0, with no model at all: the refusals are the point (a broken plugin, an incompatible version, a rollback, the first screen
// back after removal), so they go straight through the app's own API (`ui.plugins.*`, the calls behind the `ui_plugin_*` tools and the Extensions tab) and the DOM is
// read as the person would. That the install asks a person even in Full access is asserted in the live specs, where the real agent's `ui_plugin_write` (op `install`) raises the card.
import { connectClient } from "./Client";
import { BROKEN_PROBLEM_FRAGMENT, FUTURE_ENGINES_RANGE, NavTitle, PluginId } from "./fixtures/Names";
import { brokenPlugin, incompatiblePlugin, navPluginV1, navPluginV2 } from "./fixtures/Plugins";
import { assert, chromeDigest, launch, newChat, newRun, runSpec } from "./Steps";
import { installed } from "./Live";
import { waitFor } from "./support/Index";

await runSpec("loop", async (checks) => {
  const run = newRun("loop");
  const desktop = await launch("loop", run);
  const page = desktop.page;
  const first = await chromeDigest(page);
  const app = await connectClient(page);
  const client = app.client;
  const link = (title: string) => page.getByRole("link", { name: title });
  const statusOf = async (id: string): Promise<string | undefined> => (await installed(app)).find((one) => one.id === id)?.status;

  await checks.check("validation refuses a broken plugin with a sentence, and installing it is refused too", async () => {
    const checked = await client.ui.plugins.validate({ files: { ...brokenPlugin } });
    assert.equal(checked.ok, false);
    assert((checked.problems ?? []).join("\n").includes(BROKEN_PROBLEM_FRAGMENT), `no "${BROKEN_PROBLEM_FRAGMENT}" in ${JSON.stringify(checked.problems)}`);
    const refused = await client.ui.plugins.install({ files: { ...brokenPlugin }, status: "active" });
    assert.notEqual(refused.application, "applied");
    assert.equal(await statusOf(PluginId.nav), undefined);
  });
  await checks.check("an incompatible version is refused before anything is written, naming the range", async () => {
    const refused = await client.ui.plugins.install({ files: { ...incompatiblePlugin }, status: "active" });
    assert.notEqual(refused.application, "applied");
    assert(JSON.stringify(refused).includes(FUTURE_ENGINES_RANGE), `the refusal does not name ${FUTURE_ENGINES_RANGE}: ${JSON.stringify(refused)}`);
    assert.equal(await statusOf(PluginId.incompatible), undefined);
  });
  let firstVersion = -1;
  await checks.check("version 1 installs and shows, version 2 differs visibly", async () => {
    const one = await client.ui.plugins.install({ files: { ...navPluginV1 }, status: "active" });
    assert.equal(one.application, "applied");
    firstVersion = one.documentVersion ?? -1;
    await link(NavTitle.v1).waitFor({ state: "visible", timeout: 60_000 });
    assert.equal((await client.ui.plugins.install({ files: { ...navPluginV2 }, status: "active" })).application, "applied");
    await link(NavTitle.v2).waitFor({ state: "visible", timeout: 60_000 });
    assert.equal(await link(NavTitle.v1).count(), 0);
  });
  await checks.check("a rollback restores version 1", async () => {
    const restored = await client.ui.plugins.restore({ id: PluginId.nav, version: firstVersion });
    assert.equal(restored.application, "applied", JSON.stringify(restored));
    await link(NavTitle.v1).waitFor({ state: "visible", timeout: 60_000 });
    assert.equal(await link(NavTitle.v2).count(), 0);
  });
  await checks.check("turning the plugin off returns the first screen's digest", async () => {
    await client.ui.plugins.setStatus({ id: PluginId.nav, status: "disabled" });
    await waitFor(async () => (await link(NavTitle.v1).count()) === 0, 60_000, "the nav link is gone");
    await newChat(page);
    assert.deepEqual(await chromeDigest(page), first);
  });
});

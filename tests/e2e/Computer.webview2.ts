import { goTo, launch, newRun, ROUTE, runSpec, assert } from "./Steps";

await runSpec("computer", async (checks) => {
  const run = newRun("computer");
  const desktop = await launch("computer", run);
  const page = desktop.page;

  await checks.check("Settings > Computer shows the availability status and the consent facts", async () => {
    await goTo(page, ROUTE.settings);
    await page.getByRole("link", { name: "Computer", exact: true }).or(page.getByRole("button", { name: "Computer", exact: true })).or(page.getByText("Computer", { exact: true })).first().click();
    const region = page.getByRole("region", { name: "Computer" });
    await region.waitFor({ state: "visible", timeout: 60_000 });
    await region.getByRole("status").first().waitFor({ state: "visible", timeout: 60_000 });
    assert((await region.getByRole("status").first().getAttribute("data-view")) !== null, "the status has no data-view");
  });

  await checks.check("the screenshots-to-the-model switch is off by default", async () => {
    const toggle = page.getByRole("switch", { name: "Send screenshots to the model" });
    await toggle.waitFor({ state: "visible", timeout: 30_000 });
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
  });

  await checks.check("the allowed applications section is present", async () => {
    await page.getByText("Allowed applications", { exact: true }).first().waitFor({ state: "visible", timeout: 30_000 });
  });

  await checks.check("the stop control is absent while no window is granted", async () => {
    await goTo(page, ROUTE.board);
    assert.equal(await page.locator("[data-surface='computer-stop']").count(), 0, "the stop control shows with no grant");
  });

  await desktop.stop();
});

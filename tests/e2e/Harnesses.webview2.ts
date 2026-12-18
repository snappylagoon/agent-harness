// Written, not run: the CDP route this spec launches through is blocked on this build (docs/WEBVIEW2_TESTS.md, "Which build, which route"; the first start exited with code 2). It needs a UI Automation port before it can run.
// Subscription harnesses, live on the real desktop app (plan 2026-12-17-subscription-harnesses-plan.md, steps h1, h3, h7), with no model call:
// the host probes the four CLIs on THIS machine (`harnesses.status`), Settings > Harnesses shows the same states, and the composer's harness selector offers the
// ready ones and disables the rest. What each state is depends on which CLIs the person has installed, so the checks compare the screen with the host's answer.
import { HarnessAvailability } from "@agent-harness/core/Harnesses";

import { connectClient } from "./Client";
import { ROUTE, assert, goTo, launch, newChat, newRun, runSpec } from "./Steps";

const IDS = ["claude_code", "codex", "grok", "antigravity"] as const;
const STATES: readonly string[] = Object.values(HarnessAvailability);

await runSpec("harnesses", async (checks) => {
  const run = newRun("harnesses");
  const desktop = await launch("harnesses", run);
  const page = desktop.page;
  const app = await connectClient(page);
  let rows: readonly { readonly harnessId: string; readonly state: string }[] = [];

  await checks.check("harnesses.status answers the four harnesses, each in a known state, from the probe on this machine", async () => {
    const answer = await app.client.harnesses.status({});
    rows = answer.harnesses.map((one) => ({ harnessId: String(one.harnessId), state: String(one.state) }));
    console.log(`probe: ${rows.map((one) => `${one.harnessId}=${one.state}`).join(" ")}`);
    assert.deepEqual(rows.map((one) => one.harnessId).sort(), [...IDS].sort());
    for (const row of rows) {
      assert(STATES.includes(row.state), `${row.harnessId} has the unknown state ${row.state}`);
    }
  });

  await checks.check("Settings > Harnesses shows one row per harness with the state the host answered", async () => {
    await goTo(page, ROUTE.settings);
    await page.getByRole("link", { name: "Harnesses", exact: true }).or(page.getByRole("button", { name: "Harnesses", exact: true })).or(page.getByText("Harnesses", { exact: true })).first().click();
    await page.locator('section[aria-label="Harnesses"]').waitFor({ state: "visible", timeout: 60_000 });
    for (const row of rows) {
      const line = page.locator(`[data-harness="${row.harnessId}"][data-state]`).first();
      await line.waitFor({ state: "visible", timeout: 60_000 });
      assert.equal(await line.getAttribute("data-state"), row.state);
    }
    await page.screenshot({ path: `${run.root}/harnesses-settings.png` });
  });

  await checks.check("the terms note about the vendor's own login is on the page", async () => {
    const note = (await page.locator('[data-slot="harness-terms-note"]').first().innerText()).toLowerCase();
    assert(note.includes("login") || note.includes("sign"), `unexpected terms note: ${note}`);
  });

  await checks.check("a harness that is not signed out offers no Sign in button", async () => {
    for (const row of rows) {
      const buttons = await page.locator(`[data-harness="${row.harnessId}"][data-state]`).first().getByRole("button", { name: /sign in/i }).count();
      if (row.state !== HarnessAvailability.SignedOut) {
        assert.equal(buttons, 0, `${row.harnessId} (${row.state}) must not offer Sign in`);
      }
    }
  });

  await checks.check("the model popover's harness section lists the four harnesses, and only a ready one is selectable", async () => {
    await newChat(page);
    const modelButton = page.getByRole("button", { name: "Choose model" }).first();
    await modelButton.waitFor({ state: "visible", timeout: 60_000 });
    await modelButton.click();
    for (const row of rows) {
      const item = page.locator(`[role="radio"][data-harness="${row.harnessId}"]`).first();
      await item.waitFor({ state: "visible", timeout: 30_000 });
      const disabled = (await item.getAttribute("aria-disabled")) === "true" || (await item.getAttribute("data-disabled")) !== null;
      assert.equal(disabled, row.state !== HarnessAvailability.Ready, `${row.harnessId} is ${row.state} but disabled=${disabled}`);
    }
    await page.screenshot({ path: `${run.root}/harnesses-selector.png` });
    await page.keyboard.press("Escape");
  });
});

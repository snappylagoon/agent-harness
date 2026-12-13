// Live (F6c, docs/specs/FREEHAND_ADOPTION_PLAN.md): the Changes view. A real agent creates and then edits a file in the project folder; the turn chip shows on the turn card, the
// Changes pane opens on it and shows the diff, an undo asks first and puts the file back, and an undo after a manual edit is refused with the conflict shown.
// The page is read by the slots the app owns (`turn-changes-chip`, `changes-*`), never the agent's words; the folder is read from disk. Run alone, after `app:sidecar`.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { connect, driveUntil, openProjectChat, runLiveSpec } from "./Live";
import { assert, launch, newRun, AUTHOR_TOOLS } from "./Steps";

const NAME = "changes-app";
const FIRST = "Create a file notes.txt in this project's folder with exactly one line: first line. Write it yourself with your file tools; do not delegate.";
const SECOND = "Now edit notes.txt: add a second line, second line. Write it yourself; do not delegate.";

await runLiveSpec("changes", async (checks, live) => {
  const run = newRun("changes");
  live.dumpTo = run.root;
  const desktop = await launch("changes", run, { fileTools: AUTHOR_TOOLS });
  const page = desktop.page;
  const app = await connect(page);
  // the project's own folder (`<data>/projects/<slug>`), not the linked repo in the seed
  const file = join(run.dataDir, "projects", NAME, "notes.txt");
  const chips = page.locator('[data-slot="turn-changes-chip"]');
  const send = async (text: string): Promise<void> => {
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
    await page.getByRole("button", { name: "Send", exact: true }).click();
  };

  await checks.check("the agent creates a file and the turn card shows the chip", async () => {
    await openProjectChat(page, app, live, run, NAME);
    await send(FIRST);
    await driveUntil(page, app, live, "the chip of the first turn", async () => existsSync(file) && (await chips.count()) >= 1);
    assert((await chips.first().innerText()).includes("1 file"), `the chip says ${await chips.first().innerText()}`);
  });
  await checks.check("the chip opens the Changes pane, and a file opens its diff", async () => {
    await chips.first().click();
    await page.locator('[data-slot="changes-pane"]').waitFor({ state: "visible", timeout: 30_000 });
    await page.locator('[data-slot="changes-file"]').first().click();
    await page.locator('[data-slot="changes-diff"]').waitFor({ state: "visible", timeout: 30_000 });
    assert((await page.locator('[data-slot="changes-diff"]').innerText()).includes("first line"), "the diff does not show the new line");
  });
  await checks.check("an edit adds a second turn to the list", async () => {
    await page.getByRole("tab", { name: /chat/i }).first().click().catch(() => undefined);
    await send(SECOND);
    await driveUntil(page, app, live, "a second turn with changes", async () => readFileSync(file, "utf8").includes("second line") && (await page.locator('[data-slot="changes-turn"]').count()) >= 2);
  });
  await checks.check("undo asks first, naming the file, then puts the last turn back", async () => {
    await page.locator('[data-slot="changes-turn"]').first().getByRole("button", { name: "Undo", exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor({ state: "visible", timeout: 30_000 });
    assert((await dialog.innerText()).includes("notes.txt"), "the confirmation does not name the file");
    assert(readFileSync(file, "utf8").includes("second line"), "the file changed before the confirmation");
    await dialog.getByRole("button", { name: "Confirm undo" }).click();
    await driveUntil(page, app, live, "the file back to one line", async () => !readFileSync(file, "utf8").includes("second line"));
  });
  await checks.check("an undo after a manual edit is refused, the conflict is shown and the file stays as edited", async () => {
    writeFileSync(file, "first line\nmine\n");
    await page.locator('[data-slot="changes-turn"]').last().getByRole("button", { name: "Undo", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Confirm undo" }).click();
    await page.locator('[data-slot="changes-conflict"]').waitFor({ state: "visible", timeout: 30_000 });
    assert((await page.locator('[data-slot="changes-conflict"]').innerText()).includes("notes.txt"), "the conflict does not name the file");
    assert.equal(readFileSync(file, "utf8"), "first line\nmine\n");
  });
});

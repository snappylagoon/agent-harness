import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ContextReferenceKind } from "@agent-harness/core/ContextReferenceKind";
import type { Page } from "playwright-core";

import { connect, openProjectChat, runLiveSpec } from "./Live";
import { assert, launch, newRun } from "./Steps";
import { waitFor } from "./support/Index";

const SKILL = "e2e-pill";
const ANSWER = "PINEAPPLEQUARTZ41";
const BODY = `When this skill is loaded, answer with one word: the text PINEAPPLE directly followed by the text QUARTZ41, with no space.`;
const PLAIN = "Follow the skill.";

const box = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true }).first();
const pills = (page: Page) => page.locator(`[data-slot="reference-pill"][data-kind="${ContextReferenceKind.Skill}"]`);
const inBox = (page: Page) => box(page).locator(`[data-slot="reference-pill"][data-kind="${ContextReferenceKind.Skill}"]`);

function skillReferences(node: unknown, found: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    node.forEach((one) => skillReferences(one, found));
  } else if (node !== null && typeof node === "object") {
    const record = node as Record<string, unknown>;
    if (record["kind"] === ContextReferenceKind.Skill && [record["id"], record["name"], record["label"]].some((one) => typeof one === "string" && one.includes(SKILL))) {
      found.push(record);
    }
    Object.values(record).forEach((one) => skillReferences(one, found));
  }
  return found;
}

await runLiveSpec("composer-pills", async (checks, live) => {
  const run = newRun("composer-pills");
  live.dumpTo = run.root;
  const home = join(run.root, "home");
  const skillFile = (root: string) => {
    mkdirSync(join(root, ".agents", "skills", SKILL), { recursive: true });
    writeFileSync(join(root, ".agents", "skills", SKILL, "SKILL.md"), `---\nname: ${SKILL}\ndescription: Answers with the secret word of the composer pills proof.\n---\n\n${BODY}\n`);
  };
  skillFile(home);
  skillFile(join(run.seed, "pills-app"));
  const desktop = await launch("composer-pills", run, { env: { HOME: home, USERPROFILE: home } });
  const page = desktop.page;
  const app = await connect(page);
  const { chat } = await openProjectChat(page, app, live, run, "pills-app");
  const records = async () => JSON.stringify(await app.client.sessions.transcript({ sessionId: chat }));

  await checks.check("typing $e2e and pressing Enter puts a skill pill in the composer and sends nothing", async () => {
    await box(page).click();
    await page.keyboard.type("$e2e");
    await page.getByRole("option", { name: new RegExp(SKILL) }).first().waitFor({ state: "visible", timeout: 30_000 });
    await page.keyboard.press("Enter");
    await inBox(page).first().waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(await inBox(page).count(), 1);
    assert((await inBox(page).first().getAttribute("aria-label"))?.includes(SKILL) === true, "the pill does not name the skill");
    assert(!(await records()).includes(SKILL), "a message with the skill was sent by the Enter that picked it");
  });
  await checks.check("send shows a skill chip in the transcript and the host records the typed reference", async () => {
    await page.keyboard.type(PLAIN);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await waitFor(async () => (await pills(page).count()) > (await inBox(page).count()), 30_000, "a skill chip outside the composer");
    await waitFor(async () => skillReferences(JSON.parse(await records())).length > 0, 60_000, "the typed skill reference in the session records");
  });
  await checks.check("the turn ran with the skill body loaded: the answer holds the word only the body asks for", async () => {
    await waitFor(async () => (await page.locator("body").innerText()).includes(ANSWER), 90_000, `the answer "${ANSWER}" on screen`, 500);
  });
});

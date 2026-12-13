// Proof 3 (plan 8.0), live: a real agent adds a file explorer in the right sidebar. The request is the owner's sentence plus one short hook, that the tree is a real
// tree (roles tree and treeitem), because arrow-key behaviour cannot be checked without it. The refusals of `files.tree` are asked of the host directly.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Page } from "playwright-core";

import { assertLoop, connect, installed, manifestOnDisk, openLiveChat, runLiveSpec, toolRecords, trail, waitActive } from "./Live";
import { assert, goTo, launch, newRun, ROUTE } from "./Steps";
import { AUTHOR_TOOLS } from "./Steps";
import { reload, seedEscape, seedManyFiles, seedProject, waitFor } from "./support/Index";

const REQUEST = "Add a file explorer on the right. Make it a real tree (role tree, rows with role treeitem) that I can walk with the arrow keys.";
/** A line in a file of the project: it must never appear on the wire. */
const MARKER = "E2E-FILE-CONTENT-MARKER-9137";

const sidebar = (page: Page) => page.locator('[data-surface="sidebar-right"]');
const rows = (page: Page) => sidebar(page).getByRole("treeitem");
const text = async (page: Page): Promise<string> => await sidebar(page).innerText();

await runLiveSpec("explorer", async (checks, live) => {
  const run = newRun("explorer");
  live.dumpTo = run.root;
  const { alpha, beta } = seedProject(run.seed);
  writeFileSync(join(alpha, "src", "marker.ts"), `// ${MARKER}\n`);
  const escape = seedEscape(run.seed);
  const many = seedManyFiles(run.seed);
  const desktop = await launch("explorer", run, { fileTools: AUTHOR_TOOLS, folders: [escape.inside, many] });
  const page = desktop.page;
  const app = await connect(page);
  const wire: string[] = [];
  page.on("response", (response) => {
    if (response.url().includes("/files/tree")) {
      void response.text().then((body) => wire.push(body), () => undefined);
    }
  });
  const project = await app.client.projects.create({ name: "e2e-project", repos: [alpha, beta] });
  let plain = "";
  let inProject = "";
  let id = "";

  await checks.check("the agent builds, validates and installs the plugin, and a person approves the install", async () => {
    // the real flow: a chat of a project with two repos (the orchestrator files an issue and delegates to the builder)
    inProject = await openLiveChat(page, app, live, { project: project.id, title: "project chat" });
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(REQUEST);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const { result, asks } = await waitActive(page, app, live, "explorer install", "Yes, keep it: make it active.");
    id = result.id;
    assert(manifestOnDisk(run, id), `no ui.plugin.json on disk for ${id}`);
    await assertLoop(app, asks);
  });
  await checks.check("the right sidebar shows the project's two repos as a tree", async () => {
    await sidebar(page).waitFor({ state: "visible", timeout: 90_000 });
    await waitFor(async () => (await rows(page).count()) > 0, 60_000, "tree rows in the right sidebar");
    await waitFor(async () => (await text(page)).includes("alpha") && (await text(page)).includes("beta"), 30_000, "alpha and beta in the sidebar");
  });
  await checks.check("the sidebar shows on the Tasks screen too", async () => {
    await goTo(page, ROUTE.board);
    await sidebar(page).waitFor({ state: "visible", timeout: 30_000 });
  });
  await checks.check("the width is kept across a route change and a reload", async () => {
    // the page has other separators (the Chats and Agents split, the left sidebar rail): this one is the right column's own
    const separator = page.getByRole("separator", { name: "Resize the right sidebar" });
    await separator.focus();
    const before = Number(await separator.getAttribute("aria-valuenow"));
    for (let key = 0; key < 3; key++) {
      await page.keyboard.press("ArrowLeft");
    }
    const wider = await separator.getAttribute("aria-valuenow");
    assert(Number(wider) > before, `width ${before} did not grow (${wider})`);
    await goTo(page, ROUTE.settings);
    await goTo(page, ROUTE.board);
    assert.equal(await separator.getAttribute("aria-valuenow"), wider);
    // the Tasks screen has no composer, which `reload` waits for: wait for the right column's separator instead
    await page.reload({ waitUntil: "domcontentloaded" });
    await separator.waitFor({ state: "visible", timeout: 60_000 });
    assert.equal(await separator.getAttribute("aria-valuenow"), wider);
  });
  await checks.check("a plain chat re-roots the tree (no project folder), and the project chat brings it back", async () => {
    // A chat with no project has no folder of its own: its roots are the folders given to every chat (the project's repos are among them, `projects.create` gives them
    // to the file tools), so what tells the two chats apart is the project's own folder, the root `workspace`.
    plain = await openLiveChat(page, app, live, { title: "plain chat with a folder" });
    await waitFor(async () => (await text(page)).includes("inside") && !(await text(page)).includes("workspace"), 60_000, "the plain chat's folders, with no project folder, in the sidebar");
    await page.evaluate(`location.hash = ${JSON.stringify(`#/sessions/${inProject}`)}`);
    await waitFor(async () => (await text(page)).includes("workspace") && (await text(page)).includes("alpha") && (await text(page)).includes("beta"), 60_000, "the project folder, alpha and beta back in the sidebar of the project chat");
  });
  await checks.check("arrow keys and the pointer expand and collapse a folder", async () => {
    const first = rows(page).first();
    // two valid tree patterns: a tabbable row (roving tabindex) or a tabbable tree that names the active row (aria-activedescendant)
    await ((await first.getAttribute("tabindex")) === null ? page.getByRole("tree").first() : first).focus();
    const state = await first.getAttribute("aria-expanded");
    assert(state !== null, "the first tree row is not an expandable folder (no aria-expanded)");
    await page.keyboard.press(state === "true" ? "ArrowLeft" : "ArrowRight");
    await waitFor(async () => (await first.getAttribute("aria-expanded")) !== state, 10_000, "an arrow key flips aria-expanded");
    await page.keyboard.press(state === "true" ? "ArrowRight" : "ArrowLeft");
    await waitFor(async () => (await first.getAttribute("aria-expanded")) === state, 10_000, "the opposite arrow key flips it back");
    await first.click();
    await waitFor(async () => (await first.getAttribute("aria-expanded")) !== state, 10_000, "a click flips aria-expanded");
  });
  await checks.check("nothing outside the granted folders is shown or served (the host's own refusals)", async () => {
    assert(!(await text(page)).includes("secret.txt"), "the sidebar shows a file of the folder outside the grant");
    await assert.rejects(() => app.client.files.tree({ sessionId: plain, path: escape.outside }), (error: Error) => error.message.includes(escape.outside) || /path_not_granted/.test(error.message));
    await assert.rejects(() => app.client.files.tree({ sessionId: plain, path: escape.link }), /path_not_granted|not inside a folder granted/);
    const level = (await app.client.files.tree({ sessionId: plain, path: escape.inside })) as unknown as { entries: { name: string; kind: string }[] };
    assert.equal(level.entries.find((one) => one.name === "link-out")?.kind, "link");
  });
  await checks.check("no file content went over the wire", async () => {
    await reload(page);
    await waitFor(async () => (await rows(page).count()) > 0, 60_000, "tree rows after the reload");
    await rows(page).first().click();
    await waitFor(() => wire.length > 0, 30_000, "a files.tree answer seen by the page");
    for (const body of wire) {
      assert(!body.includes('"content"') && !body.includes(MARKER), `file content in a files.tree answer: ${body.slice(0, 200)}`);
    }
    const alphaSrc = JSON.stringify(await app.client.files.tree({ projectId: project.id, path: join(alpha, "src") }));
    assert(alphaSrc.includes("marker.ts") && !alphaSrc.includes(MARKER) && !alphaSrc.includes('"content"'), "files.tree must list names and kinds only");
  });
  await checks.check("a folder of a thousand entries stays usable: far fewer rows in the page than entries", async () => {
    // the thousand files are in a folder given to every chat: look at it in the plain chat
    await page.evaluate(`location.hash = ${JSON.stringify(`#/sessions/${plain}`)}`);
    await waitFor(async () => (await text(page)).includes("many"), 60_000, "the many folder in the plain chat's sidebar");
    const folder = rows(page).filter({ hasText: "many" }).first();
    await folder.click();
    for (let index = 0; index < 10; index++) {
      const dir = rows(page).filter({ hasText: new RegExp(`^\\s*d${index}\\s*$`) }).first();
      if ((await dir.count()) > 0) {
        await dir.click();
      }
    }
    assert((await rows(page).count()) < 500, `${await rows(page).count()} tree rows in the DOM for a thousand entries (not windowed)`);
  });
  await checks.check("turning the plugin off removes the sidebar column", async () => {
    await app.client.ui.plugins.setStatus({ id, status: "disabled" });
    await sidebar(page).waitFor({ state: "detached", timeout: 60_000 });
    assert.equal((await installed(app)).find((one) => one.id === id)?.status, "disabled");
  });
  console.log(`explorer: the agent did: ${await trail(app)}; ${(await toolRecords(app)).length} tool calls in the records`);
});

// Live: a chat that delegates exactly one sub-agent shows that sub-agent as its own row, with no "Started 1 subagent" folder above it (MIN_GROUP_SIZE in features/subagents/Rows.ts).
// The page is read by the slots the app owns (`subagent-row`, `subagent-group`), never the agent's words.
import { connect, driveUntil, openProjectChat, runLiveSpec, trail } from "./Live";
import { assert, launch, newRun, AUTHOR_TOOLS } from "./Steps";

const REQUEST = "Delegate exactly one task to your builder sub-agent: have it list the files of this project's repo and say how many there are. Start only that one sub-agent, no other.";

await runLiveSpec("subagent-row", async (checks, live) => {
  const run = newRun("subagent-row");
  live.dumpTo = run.root;
  const desktop = await launch("subagent-row", run, { fileTools: AUTHOR_TOOLS });
  const page = desktop.page;
  const app = await connect(page);
  let chat = "";

  const children = async (): Promise<number> => {
    const listed = (await app.client.sessions.list({})) as unknown as { items: { parentSessionId?: string | null }[] };
    return listed.items.filter((one) => one.parentSessionId !== null && one.parentSessionId !== undefined).length;
  };

  await checks.check("the lead delegates one sub-agent and its row shows in the chat", async () => {
    chat = (await openProjectChat(page, app, live, run, "subagent-row-app")).chat;
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(REQUEST);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await driveUntil(page, app, live, "one sub-agent row", async () => (await children()) >= 1 && (await page.locator('[data-slot="subagent-row"]').count()) >= 1);
  });
  await checks.check("exactly one sub-agent row and no 'Started 1 subagent' folder", async () => {
    await page.evaluate(`location.hash = ${JSON.stringify(`#/sessions/${chat}`)}`);
    await page.locator('[data-slot="subagent-row"]').first().waitFor({ state: "visible", timeout: 30_000 });
    assert.equal(await children(), 1, `the lead started more than one sub-agent, so this proves nothing about one (the agent did: ${await trail(app)})`);
    assert.equal(await page.locator('[data-slot="subagent-row"]').count(), 1);
    assert.equal(await page.locator('[data-slot="subagent-group"][data-kind="kicked_off"]').count(), 0);
    assert.equal(await page.getByText(/Started 1 subagent/).count(), 0);
  });
});

// Proof 2 (plan 8.0), live: the person asks a real agent for a draggable pomodoro; the specs then check the page, the host's list and the disk, never the agent's words.
// The request is the owner's sentence as it is. The widget is found by what the host owns (the floating layer, its `Move <title>` handle) and by roles and text.
import type { Page } from "playwright-core";

import { activePlugin, assertLoop, connect, installed, manifestOnDisk, openProjectChat, runLiveSpec, trail, waitActive } from "./Live";
import { assert, goTo, launch, newRun, ROUTE } from "./Steps";
import { AUTHOR_TOOLS } from "./Steps";
import { waitFor } from "./support/Index";

type Box = { x: number; y: number; width: number; height: number };
const REQUEST = "Give me a pomodoro timer I can drag.";
const CLOCK = /\b\d{1,2}:\d{2}\b/;

const widgetOf = (page: Page) => page.locator('[data-surface="floating"]').first();
const boxOf = async (page: Page): Promise<Box> => {
  const box = await widgetOf(page).boundingBox();
  assert(box !== null, "the pomodoro widget has no box");
  return box;
};
const shown = async (page: Page): Promise<string> => (await widgetOf(page).innerText()).match(CLOCK)?.[0] ?? "";
type Reading = { at: number; text: string };
const describe = (readings: readonly Reading[]): string => readings.map((one) => `${one.at - readings[0]!.at}ms=${one.text || "(none)"}`).join(" ");
/**
 * Read the display every 250 ms until `done(readings)`, or for the whole `ms` when `whole`; past the limit without `done` it throws `STALE: <what>` with every reading
 * (its time since the first and its text), so a failure says what the widget showed rather than that a wait ended.
 */
async function readUntil(page: Page, ms: number, done: (readings: readonly Reading[]) => boolean, what: string, whole = false): Promise<Reading[]> {
  const readings: Reading[] = [];
  const begin = Date.now();
  while (Date.now() - begin < ms) {
    readings.push({ at: Date.now(), text: await shown(page) });
    if (!whole && done(readings)) {
      return readings;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!whole) {
    throw new Error(`STALE: ${what} (${ms} ms); read: ${describe(readings)}`);
  }
  return readings;
}
const button = (page: Page, name: RegExp) => widgetOf(page).getByRole("button", { name }).first();

async function dragBy(page: Page, dx: number, dy: number): Promise<void> {
  const handle = await widgetOf(page).getByRole("button", { name: /^Move\b/i }).first().boundingBox();
  assert(handle !== null, "the widget has no `Move ...` drag handle");
  const from = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 8 });
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 });
  await page.mouse.up();
}

await runLiveSpec("pomodoro", async (checks, live) => {
  const run = newRun("pomodoro");
  live.dumpTo = run.root;
  const desktop = await launch("pomodoro", run, { fileTools: AUTHOR_TOOLS });
  const page = desktop.page;
  const app = await connect(page);
  let id = "";

  await checks.check("the agent builds, validates and installs the plugin, and a person approves the install", async () => {
    await openProjectChat(page, app, live, run, "pomodoro-app");
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(REQUEST);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const { result, asks } = await waitActive(page, app, live, "pomodoro install", "Yes, keep it: make it active.");
    id = result.id;
    assert(manifestOnDisk(run, id), `no ui.plugin.json on disk for ${id}`);
    await assertLoop(app, asks);
  });
  await checks.check("the widget floats on the chat", async () => {
    await widgetOf(page).waitFor({ state: "visible", timeout: 60_000 });
    assert(CLOCK.test(await shown(page)) || (await shown(page)) !== "", `no time shown: ${await widgetOf(page).innerText()}`);
  });
  for (const [name, hash] of [["Tasks", ROUTE.board], ["settings", ROUTE.settings]] as const) {
    await checks.check(`the widget shows on the ${name} screen`, async () => {
      await goTo(page, hash);
      await widgetOf(page).waitFor({ state: "visible", timeout: 30_000 });
    });
  }
  await checks.check("start changes the display, pause freezes it, reset restores it (real seconds)", async () => {
    const before = await shown(page);
    assert(before !== "", `no clock reading before start: ${await widgetOf(page).innerText()}`);
    await button(page, /start|play|resume/i).click();
    // The widget's own tick, read for real seconds: the display must take two new values (two ticks), a real second or more apart (the clock ticks once a second), within 20 s. A widget the
    // agent wrote may take a moment to mount its timer, so the poll is long; it is never a single wait on one change.
    const seen = await readUntil(page, 20_000, (readings) => new Set(readings.map((one) => one.text).filter((text) => text !== before)).size >= 2, "the display takes two new values after start");
    const first = seen.find((one) => one.text !== before);
    assert(first !== undefined && seen[seen.length - 1]!.at - first.at >= 900, `the two new values came only ${seen[seen.length - 1]!.at - (first?.at ?? 0)} ms: ${describe(seen)}`);
    await button(page, /pause|stop/i).click();
    // a tick already in flight when the button was pressed lands first; from then on the display must stay put for 2.5 s (at least two ticks of a running clock)
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    const frozen = await shown(page);
    const during = await readUntil(page, 2_500, () => false, "", true);
    assert(during.every((one) => one.text === frozen), `the display moved while paused (frozen at ${frozen}): ${describe(during)}`);
    await button(page, /reset/i).click();
    await readUntil(page, 10_000, (readings) => readings[readings.length - 1]!.text === before, `reset restores the first display ${before}`);
  });
  await checks.check("a pointer drag moves the widget and the place survives a reload", async () => {
    await goTo(page, ROUTE.board);
    await widgetOf(page).waitFor({ state: "visible", timeout: 30_000 });
    await page.waitForTimeout(1_000); // the layer settles after a route change before it takes a pointer
    const before = await boxOf(page);
    await dragBy(page, 120, 90);
    const handle = await widgetOf(page).getByRole("button", { name: /^Move\b/i }).first().boundingBox();
    await waitFor(async () => Math.abs((await boxOf(page)).x - (before.x + 120)) < 6, 5_000, `the widget moves by the drag (handle ${JSON.stringify(handle)}, widget ${JSON.stringify(await boxOf(page))}, was ${JSON.stringify(before)})`);
    const moved = await boxOf(page);
    assert(Math.abs(moved.y - (before.y + 90)) < 6, `moved to ${moved.x},${moved.y} from ${before.x},${before.y}`);
    await page.reload({ waitUntil: "load" });
    await widgetOf(page).waitFor({ state: "visible", timeout: 30_000 });
    const after = await boxOf(page);
    assert(Math.abs(after.x - moved.x) < 4 && Math.abs(after.y - moved.y) < 4, `after reload ${after.x},${after.y}, was ${moved.x},${moved.y}`);
  });
  await checks.check("a drag beyond the edge is clamped inside the window", async () => {
    await dragBy(page, 5000, -5000);
    const box = await boxOf(page);
    const size = await page.evaluate<{ w: number; h: number }>("({ w: window.innerWidth, h: window.innerHeight })");
    assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= size.w + 1 && box.y + box.height <= size.h + 1, `box ${JSON.stringify(box)} leaves ${size.w}x${size.h}`);
  });
  await checks.check("turning the plugin off removes the widget (the Extensions tab's own call)", async () => {
    await app.client.ui.plugins.setStatus({ id, status: "disabled" });
    await widgetOf(page).waitFor({ state: "detached", timeout: 60_000 });
    assert.equal((await installed(app)).find((one) => one.id === id)?.status, "disabled");
    assert.equal(await activePlugin(app), false);
  });
  console.log(`pomodoro: the agent did: ${await trail(app)}`);
});

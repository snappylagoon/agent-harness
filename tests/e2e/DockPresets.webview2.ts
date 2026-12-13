// Layout presets, pane moves and named saved layouts of the dock (plan docs/specs/DOCK_WORKSPACE_PLAN.md, D13), checked in the real desktop app. No model: the four sessions are made through the
// app's own client and opened side by side with real pointer drags of sidebar rows (as Dock.webview2.ts does); every operation is the palette command, then the geometry is read from the
// bounding boxes of the `[data-pane-id]` panes (equal columns, the main share of about 60 %, a 2x2 grid, a stack) and the group count from the library's `.dv-groupview` elements.
// A saved layout is checked across a restart by kill (after the settle wait: WebView2 commits localStorage about 5 s after a write) and across a graceful quit (the tray's Quit path, no wait).
import { join } from "node:path";
import type { Page } from "playwright-core";

import { connectClient } from "./Client";
import { assert, goTo, launch, newRun, runSpec, sessionIdOf } from "./Steps";
import { dropRightOf, paneOf, palette, panes, waitFor } from "./support/Index";

const SETTLE_MS = 8_000; // the layout is written 500 ms after its last change; WebView2 commits localStorage to disk about 5 s after a write (the app is killed, not closed)
const PX = 6; // a pixel tolerance for the gutters and the rounding of the library
const SHARE = 0.06; // a tolerance on a share of the dock (the tab header of a group is not in the pane's box)

const groups = (page: Page) => page.locator(".dv-groupview");
const sessionsShown = async (page: Page): Promise<string[]> => (await panes(page).evaluateAll((all) => all.map((one) => (one as { getAttribute(name: string): string | null }).getAttribute("data-pane-session") ?? ""))).sort();

type Box = { x: number; y: number; width: number; height: number };

/** The box of the pane of each session. */
async function boxesOf(page: Page, ids: readonly string[]): Promise<Record<string, Box>> {
  const found: Record<string, Box> = {};
  for (const id of ids) {
    const box = await paneOf(page, id).first().boundingBox();
    assert(box !== null, `no box for the pane of ${id}`);
    found[id] = box;
  }
  return found;
}

/** The sessions in reading order: the panes in rows (the top within a tolerance) from left to right, rows from top to bottom. */
function readingOrder(boxes: Record<string, Box>): string[] {
  return Object.entries(boxes)
    .sort(([, a], [, b]) => (Math.abs(a.y - b.y) > PX * 4 ? a.y - b.y : a.x - b.x))
    .map(([id]) => id);
}

const near = (a: number, b: number, tolerance: number): boolean => Math.abs(a - b) <= tolerance;
const all = (list: readonly number[], tolerance: number): boolean => list.every((one) => near(one, list[0] ?? 0, tolerance));
const hull = (boxes: Box[]): Box => {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return { x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y };
};

/** Wait until the panes' geometry satisfies `rule` (given the boxes in reading order); on a timeout the last boxes are in the message. */
async function geometry(page: Page, ids: readonly string[], label: string, rule: (ordered: Box[], order: string[]) => boolean): Promise<string[]> {
  let last = "";
  try {
    return await waitFor(
      async () => {
        const boxes = await boxesOf(page, ids);
        const order = readingOrder(boxes);
        last = JSON.stringify(boxes);
        return rule(order.map((id) => boxes[id] as Box), order) ? order : null;
      },
      30_000,
      label,
    );
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}; last boxes ${last}`);
  }
}

/** Every pane of the four sessions is still there, once, and the dock has `count` groups. */
async function intact(page: Page, ids: readonly string[], count?: number): Promise<void> {
  assert.deepEqual(await sessionsShown(page), [...ids].sort(), "a pane lost its session, or one was added");
  if (count !== undefined) {
    await waitFor(async () => (await groups(page).count()) === count, 30_000, `${count} groups`);
  }
}

async function saveLayoutAs(page: Page, name: string): Promise<void> {
  await palette(page, "Layout: save as ...");
  const dialog = page.getByRole("dialog", { name: "Save layout as" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.waitFor({ state: "hidden", timeout: 10_000 });
}

await runSpec("dock-presets", async (checks) => {
  const run = newRun("dock-presets");
  let desktop = await launch("dock-presets", run);
  let page = desktop.page;
  let app = await connectClient(page);
  const titles = ["Preset one", "Preset two", "Preset three", "Preset four"];
  const ids: string[] = [];
  for (const title of titles) {
    ids.push((await app.client.sessions.create({ title })).session.id);
  }
  const [one, two, three, four] = ids as [string, string, string, string];

  await checks.check("four panes, one per session, side by side", async () => {
    await goTo(page, `#/sessions/${one}`);
    await panes(page).first().waitFor({ state: "visible", timeout: 30_000 });
    // the sessions were made through the client after the page loaded: reload once when the sidebar has not followed the bus yet
    try {
      await waitFor(async () => (await page.getByRole("link", { name: titles[3] as string }).count()) > 0, 10_000, "the sidebar lists the sessions made through the client");
    } catch {
      console.log("NOTE: the sidebar did not list the new sessions 10 s after they were created (the list did not follow the bus); reloading once");
      await page.reload();
      await panes(page).first().waitFor({ state: "visible", timeout: 30_000 });
    }
    await dropRightOf(page, titles[1] as string, one);
    await waitFor(async () => (await paneOf(page, two).count()) >= 1, 30_000, "a pane of the second session");
    await dropRightOf(page, titles[2] as string, two);
    await waitFor(async () => (await paneOf(page, three).count()) >= 1, 30_000, "a pane of the third session");
    await dropRightOf(page, titles[3] as string, three);
    await waitFor(async () => (await paneOf(page, four).count()) >= 1, 30_000, "a pane of the fourth session");
    await intact(page, ids, 4);
    await paneOf(page, one).first().click(); // the focused pane is the main one of the main presets
  });

  await checks.check("even horizontal: four equal columns of one height, in the order they were opened", async () => {
    await palette(page, "Layout: even horizontal");
    const order = await geometry(page, ids, "four equal columns", (boxes) => all(boxes.map((box) => box.width), PX) && all(boxes.map((box) => box.y), PX) && all(boxes.map((box) => box.height), PX) && boxes.every((box, at) => at === 0 || box.x > (boxes[at - 1] as Box).x));
    assert.deepEqual(order, ids, "the order of the columns");
    await intact(page, ids, 4);
  });

  await checks.check("even vertical: four rows of one width and equal heights", async () => {
    await palette(page, "Layout: even vertical");
    await geometry(page, ids, "four equal rows", (boxes) => all(boxes.map((box) => box.x), PX) && all(boxes.map((box) => box.width), PX) && all(boxes.map((box) => box.height), PX * 2));
    await intact(page, ids, 4);
  });

  await checks.check("main vertical: the focused pane is the left 60 %, the other three are stacked on the right", async () => {
    await palette(page, "Layout: main vertical");
    await geometry(page, ids, "main on the left, three stacked", (boxes, order) => {
      const whole = hull(boxes);
      const main = boxes[0] as Box;
      const rest = boxes.slice(1);
      return order[0] === one && near(main.width / whole.width, 0.6, SHARE) && all(rest.map((box) => box.x), PX) && all(rest.map((box) => box.width), PX) && rest.every((box) => box.x > main.x + main.width - PX) && all(rest.map((box) => box.height), PX * 2);
    });
    await intact(page, ids, 4);
  });

  await checks.check("main horizontal: the focused pane is the top 60 %, the other three are in a row below", async () => {
    await palette(page, "Layout: main horizontal");
    await geometry(page, ids, "main on top, three in a row", (boxes, order) => {
      const whole = hull(boxes);
      const main = boxes[0] as Box;
      const rest = boxes.slice(1);
      return order[0] === one && near(main.height / whole.height, 0.6, SHARE) && all(rest.map((box) => box.y), PX) && all(rest.map((box) => box.width), PX) && rest.every((box) => box.y > main.y + main.height - PX * 6);
    });
    await intact(page, ids, 4);
  });

  await checks.check("tiled: a 2x2 grid of equal cells", async () => {
    await palette(page, "Layout: tiled");
    await geometry(page, ids, "a 2x2 grid", (boxes) => {
      const [a, b, c, d] = boxes as [Box, Box, Box, Box];
      return near(a.y, b.y, PX) && near(c.y, d.y, PX) && c.y > a.y + a.height - PX * 6 && near(a.x, c.x, PX) && near(b.x, d.x, PX) && b.x > a.x + a.width - PX && all(boxes.map((box) => box.width), PX) && all(boxes.map((box) => box.height), PX * 2);
    });
    await intact(page, ids, 4);
  });

  await checks.check("next preset steps from the tiled layout round to even horizontal", async () => {
    await page.keyboard.press("Control+Alt+L"); // the chord of "Layout: next preset": tiled is the last, so the first comes next
    await geometry(page, ids, "four equal columns again", (boxes) => all(boxes.map((box) => box.width), PX) && all(boxes.map((box) => box.y), PX));
    await intact(page, ids, 4);
  });

  await checks.check("rotate moves every pane one place along, and swap right changes the order of two", async () => {
    await palette(page, "Pane: rotate");
    const rotated = await geometry(page, ids, "the order after a rotate", (_boxes, order) => order[0] === four && order[1] === one);
    assert.deepEqual(rotated, [four, one, two, three], "rotate: the last pane comes first");
    await paneOf(page, four).first().click();
    await page.keyboard.press("Control+Alt+Shift+ArrowRight"); // the chord of "Pane: swap right"
    const swapped = await geometry(page, ids, "the order after a swap right", (_boxes, order) => order[0] === one && order[1] === four);
    assert.deepEqual(swapped, [one, four, two, three], "swap right: the focused pane trades places with the one on its right");
    assert.equal(await sessionIdOf(page), four, "the focus followed the pane that moved");
    await intact(page, ids, 4);
  });

  await checks.check("flip split turns the row into a column", async () => {
    await palette(page, "Pane: flip split");
    await geometry(page, ids, "a column", (boxes) => all(boxes.map((box) => box.x), PX) && all(boxes.map((box) => box.width), PX));
    await intact(page, ids, 4);
  });

  await checks.check("join makes a pane a tab of its neighbour (one group fewer) and break out gives it its own split again", async () => {
    await palette(page, "Layout: even horizontal");
    await geometry(page, ids, "four columns", (boxes) => all(boxes.map((box) => box.y), PX));
    await paneOf(page, one).first().click();
    await palette(page, "Pane: join the pane on its right");
    await intact(page, ids, 3);
    await palette(page, "Pane: break out to its own split");
    await intact(page, ids, 4);
  });

  let saved = "";
  const profile = join(desktop.runDir, "webview"); // the window's storage (the layout and the saved layouts), kept across every restart: the first run's folder, not the one of a relaunch

  await checks.check("a saved layout applies after the arrangement changed, with the same panes", async () => {
    await paneOf(page, one).first().click();
    await palette(page, "Layout: main vertical");
    await geometry(page, ids, "the main layout to save", (boxes) => near(boxes[0]!.width / hull(boxes).width, 0.6, SHARE));
    await saveLayoutAs(page, "Review");
    await palette(page, "Layout: even vertical");
    await geometry(page, ids, "four rows", (boxes) => all(boxes.map((box) => box.x), PX));
    await palette(page, "Layout: apply Review");
    await geometry(page, ids, "the saved main layout", (boxes, order) => order[0] === one && near(boxes[0]!.width / hull(boxes).width, 0.6, SHARE));
    await intact(page, ids, 4);
    saved = "Review";
  });

  await checks.check("a saved layout survives a restart (killed after the settle wait) and applies", async () => {
    await palette(page, "Layout: even vertical");
    await geometry(page, ids, "four rows", (boxes) => all(boxes.map((box) => box.x), PX));
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    await desktop.stop();
    desktop = await launch("dock-presets-again", run, { env: { WEBVIEW2_USER_DATA_FOLDER: profile } });
    page = desktop.page;
    app = await connectClient(page);
    await panes(page).first().waitFor({ state: "visible", timeout: 60_000 });
    await intact(page, ids, 4);
    await geometry(page, ids, "the four rows of before the restart", (boxes) => all(boxes.map((box) => box.x), PX));
    await paneOf(page, one).first().click();
    await palette(page, `Layout: apply ${saved}`);
    await geometry(page, ids, "the saved main layout after the restart", (boxes, order) => order[0] === one && near(boxes[0]!.width / hull(boxes).width, 0.6, SHARE));
    await intact(page, ids, 4);
  });

  await checks.check("a saved layout survives a graceful quit with no settle wait", async () => {
    await saveLayoutAs(page, "Quick");
    // the tray's Quit path (as in Dock.webview2.ts): the page's `quit-requested` listener flushes the layouts, stops the sidecar and calls `quit`
    await page.evaluate(`window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "quit-requested", payload: null })`).catch(() => undefined);
    const browser = desktop.browserContext.browser();
    await waitFor(() => browser === null || !browser.isConnected(), 30_000, "the app to exit after a graceful quit");
    await desktop.stop();
    desktop = await launch("dock-presets-graceful", run, { env: { WEBVIEW2_USER_DATA_FOLDER: profile } });
    page = desktop.page;
    await panes(page).first().waitFor({ state: "visible", timeout: 60_000 });
    await intact(page, ids, 4);
    await page.keyboard.press("Control+K");
    const dialog = page.getByRole("dialog", { name: "Command palette" });
    for (const name of ["Review", "Quick"]) {
      await dialog.getByText(`Layout: apply ${name}`, { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
    }
    await page.keyboard.press("Escape");
  });

  await desktop.stop();
});

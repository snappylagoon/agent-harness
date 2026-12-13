// The panes of the dock fit their group box (the screen where two chat panes sat side by side, the second wider than the window and the first with its composer toolbar cut). The left
// sidebar is at its widest (480 px); chats are opened as 2 and 3 panes at 1365 px, then the window is made 720 px (its minimum) and a pane is closed. For every pane, in the page itself:
// every visible descendant of its group lies inside the group's box and inside every clipping ancestor (text, buttons, the composer, the thread's scrollbar, the scroll-down button; a tab strip, a code block and a table
// are scrollers of their own), the pane and the thread have no horizontal scroll, the groups lie inside the window and clear of the sidebar, and the page has no horizontal scroll.
// Each chat first has a turn with a long unbroken word in the person's message (the reply is the host's default model's, scripted without `AGH_E2E_MODEL`, Haiku with it, an error notice when its login has expired: all
// make a long thread with a scrollbar), so no live model is needed.
import type { Page } from "playwright-core";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { inspectChatChrome, type ChromeMeasurement } from "./support/Chrome";
import { inspectShellSurfaces } from "./support/ShellSurfaces";

import { connectClient } from "./Client";
import { assert, goTo, launch, newRun, runSpec } from "./Steps";
import { dropRightOf, paneOf, palette, panes, waitFor } from "./support/Index";

const SIDEBAR_WIDTH_KEY = `${HARNESS_NAME}-sidebar-width`; // components/ui/lib/sidebar-width.ts
const SIDEBAR_WIDEST = 480; // its maximum
const HEIGHT = 800;
const LONG_WORD = `https://example.com/${"a".repeat(240)}`;
const ASK = `Fit check ${LONG_WORD} Reply with one fenced code block holding a single line of 200 characters, then the numbers one to thirty, one per line.`;

/** Runs in the page: what in each pane is outside its group's box (the library draws a pane in an overlay that follows the group), clipped, scrolls sideways, or is outside the window. */
const PROBE = `(() => {
  const bad = [];
  const W = innerWidth, H = innerHeight, T = 1.5;
  const name = (el) => el.tagName.toLowerCase() + (el.getAttribute("data-slot") ? "[" + el.getAttribute("data-slot") + "]" : "") + (el.getAttribute("aria-label") ? '"' + el.getAttribute("aria-label") + '"' : "") + " '" + (el.textContent || "").trim().slice(0, 24) + "'";
  const own = (el, pane) => { for (let p = el.parentElement; p && p !== pane; p = p.parentElement) if (p.matches("pre, table, [role=tablist], .chat-header")) return true; return false; };
  const groups = [...document.querySelectorAll(".dv-groupview")];
  const boxes = groups.map((g) => g.getBoundingClientRect());
  boxes.forEach((g, i) => {
    if (g.left < -T || g.right > W + T || g.top < -T || g.bottom > H + T) bad.push("group " + i + " outside the window " + W + "x" + H + ": " + Math.round(g.left) + ".." + Math.round(g.right));
    boxes.forEach((o, j) => { if (j > i && o.left < g.right - T && o.right > g.left + T && o.top < g.bottom - T && o.bottom > g.top + T) bad.push("group " + i + " overlaps group " + j); });
  });
  for (const pane of document.querySelectorAll("[data-pane-id]")) {
    const id = pane.getAttribute("data-pane-id");
    const p = pane.getBoundingClientRect();
    const overlap = (g) => Math.max(0, Math.min(g.right, p.right) - Math.max(g.left, p.left)) * Math.max(0, Math.min(g.bottom, p.bottom) - Math.max(g.top, p.top));
    const g = boxes.reduce((best, one) => (overlap(one) > overlap(best) ? one : best), boxes[0]);
    const put = (what, el, r) => bad.push(id + ": " + what + " " + name(el) + " " + Math.round(r.left) + ".." + Math.round(r.right) + " in " + Math.round(g.left) + ".." + Math.round(g.right));
    if (p.left < g.left - T || p.right > g.right + T) put("pane outside its group", pane, p);
    for (const el of pane.querySelectorAll("*")) {
      if (el.closest("svg") !== null && el.tagName.toLowerCase() !== "svg") continue;
      const style = getComputedStyle(el), r = el.getBoundingClientRect();
      if (style.display === "none" || style.visibility === "hidden" || r.width <= 1 || r.height <= 1 || el.matches(".sr-only") || own(el, pane)) continue;
      if (r.left < g.left - T || r.right > g.right + T) { put("outside the group", el, r); continue; }
      for (let q = el.parentElement; q; q = q.parentElement) {
        const c = q.getBoundingClientRect();
        if (getComputedStyle(q).overflowX !== "visible" && (r.left < c.left - T || r.right > c.right + T)) { put("clipped by " + name(q) + " at " + Math.round(c.right), el, r); break; }
        if (q === pane) break;
      }
    }
    for (const el of [pane, ...pane.querySelectorAll("[data-slot=message-scroller-viewport], [data-slot=composer-dock]")]) {
      if (el.scrollWidth > el.clientWidth + 1) put("scrolls sideways (" + el.scrollWidth + " > " + el.clientWidth + ")", el, el.getBoundingClientRect());
    }
  }
  const side = document.querySelector("[data-slot=sidebar-container]");
  if (W >= 768 && side && boxes.length > 0) {
    const edge = side.getBoundingClientRect().right;
    if (Math.min(...boxes.map((b) => b.left)) < edge - T && side.closest("[data-state=expanded]") !== null) bad.push("the dock starts at " + Math.round(Math.min(...boxes.map((b) => b.left))) + " under the sidebar that ends at " + Math.round(edge));
  }
  if (document.documentElement.scrollWidth > W) bad.push("the page scrolls sideways (" + document.documentElement.scrollWidth + " > " + W + ")");
  return bad;
})()`;

/** The thread of every pane scrolled to its top (so the scroll-down button shows), then the probe's findings. */
async function misfits(page: Page): Promise<string[]> {
  await page.evaluate(`document.querySelectorAll("[data-slot=message-scroller-viewport]").forEach((one) => { one.scrollTop = 0; })`);
  return page.evaluate<string[]>(PROBE);
}

/** Wait (the library measures on a frame) until the panes fit, or fail with every misfit. */
async function fits(page: Page, count: number, label: string): Promise<void> {
  await waitFor(async () => (await panes(page).count()) === count, 30_000, `${count} panes (${label})`);
  const chrome = await page.evaluate<ChromeMeasurement[]>(inspectChatChrome);
  assert.ok(chrome.length > 0, "chat and dock chrome exists");
  assert.deepEqual(chrome.flatMap((row) => row.problems), [], `chrome geometry (${label})`);
  let last: string[] = [];
  console.log(`${label}: window ${await page.evaluate<string>("innerWidth + \"x\" + innerHeight")}, groups ${await page.evaluate<string>("[...document.querySelectorAll(\".dv-groupview\")].map((g) => { const r = g.getBoundingClientRect(); return Math.round(r.left) + \"..\" + Math.round(r.right); }).join(\" \")")}`);
  try {
    await waitFor(async () => {
      last = [...await misfits(page), ...await page.evaluate<string[]>(inspectShellSurfaces)];
      return last.length === 0 ? true : null;
    }, 10_000, `the panes fit (${label})`);
  } catch {
    assert.fail(`${label}: ${last.length} misfits, the first: ${last.slice(0, 6).join("; ")}`);
  }
}

await runSpec("dock-fit", async (checks) => {
  const run = newRun("dock-fit");
  const desktop = await launch("dock-fit", run);
  const page = desktop.page;
  const app = await connectClient(page);
  const titles = ["Fit one", "Fit two", "Fit three"];
  const ids = await Promise.all(titles.map(async (title) => (await app.client.sessions.create({ title })).session.id));
  const [one, two, three] = ids as [string, string, string];
  for (const id of ids) {
    await app.client.turns.start({ sessionId: id, message: ASK });
  }
  await page.setViewportSize({ width: 1365, height: HEIGHT });
  await goTo(page, `#/sessions/${one}`);
  await page.evaluate(`localStorage.setItem(${JSON.stringify(SIDEBAR_WIDTH_KEY)}, "${SIDEBAR_WIDEST}")`);
  await page.reload();
  await panes(page).first().waitFor({ state: "visible", timeout: 60_000 });

  await checks.check("1365 px, the widest sidebar, 2 panes fit", async () => {
    await dropRightOf(page, "Fit two", one);
    await fits(page, 2, "1365 px, 2 panes");
  });
  await checks.check("1365 px, 3 panes fit, each with its long thread", async () => {
    await dropRightOf(page, "Fit three", two);
    await fits(page, 3, "1365 px, 3 panes");
    for (const id of ids) {
      await waitFor(async () => (await paneOf(page, id).first().innerText()).includes("Fit check") && (await paneOf(page, id).getByRole("button", { name: "Stop" }).count()) === 0, 120_000, `the turn of ${id} settled`);
    }
    await fits(page, 3, "1365 px, 3 panes with long threads");
  });
  await checks.check("the sidebar closed and opened again leaves the panes fitting", async () => {
    await page.getByRole("button", { name: "Toggle sidebar" }).first().click();
    await waitFor(async () => (await paneOf(page, one).first().boundingBox())!.x < 5, 10_000, "the dock to take the sidebar's place");
    await fits(page, 3, "sidebar closed");
    await page.getByRole("button", { name: "Toggle sidebar" }).first().click();
    await waitFor(async () => (await paneOf(page, one).first().boundingBox())!.x >= SIDEBAR_WIDEST - 5, 10_000, "the dock to make room for the sidebar");
    await fits(page, 3, "sidebar open again");
  });
  await checks.check("720 px (the window's minimum), 3 panes fit", async () => {
    await page.setViewportSize({ width: 720, height: HEIGHT });
    await fits(page, 3, "720 px, 3 panes");
  });
  await checks.check("720 px, 2 panes fit after a pane is closed", async () => {
    await paneOf(page, three).first().click();
    await palette(page, "Close pane");
    await fits(page, 2, "720 px, 2 panes");
  });
  for (const width of [800, 1024, 1137, 1280]) {
    await checks.check(`${width} px shell treatment boundary`, async () => {
      await page.setViewportSize({ width, height: HEIGHT });
      await fits(page, 2, `${width} px boundary`);
    });
  }
  await desktop.stop();
});

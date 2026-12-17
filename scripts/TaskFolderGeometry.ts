/// <reference lib="dom" />
// `bun scripts/TaskFolderGeometry.ts [--url http://localhost:14893] [--shots <dir>]`: the task folder UI (the Workspaces tab, the create and remove dialogs, the composer chip, the
// explorer roots of a bound session) keeps the shared chrome sizes (`--chrome-height`, `--chrome-control-height` in `apps/agent-harness-app/src/theme/tokens.css`), measured in
// headless Edge against the seeded demo backend (`/?demo&seed=task-folders`, `src/demo/TaskFolderSeed.ts`).
//
// Start the app first, on a port of your own (the script starts and stops nothing but its own browser), as in scripts/ToolsGeometry.ts:
//   AGENT_HARNESS_DEV_PORT=14893 bun run --cwd apps/agent-harness-app dev      (in the background, with a log)
//   bun scripts/TaskFolderGeometry.ts --url http://localhost:14893 --shots <folder>
//
// Every measurement prints one line. Rules (`problemsOf`): a list row or toolbar row is `--chrome-height` tall, an icon button or control is `--chrome-control-height` tall, a row
// does not overflow (scrollWidth - clientWidth <= 1); the composer status row (under the card) is one row at every chat column width (no child on another line, no overflow), the chip is inside the
// row and its text is one line. The width is set on the chat column (the container the labels answer to), not on the window.
// Exit 0 when every check holds, 1 otherwise; the run has a 3 minute limit (`STALE: ...`) and always closes its browser.
import { existsSync, mkdirSync } from "node:fs";

import { chromium } from "playwright-core";
import type { Page } from "playwright-core";

const EDGE = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find((path) => existsSync(path));
const TOLERANCE = 1;
const LIMIT_MS = 3 * 60_000;
export const WIDTHS = [280, 360, 480, 720, 1000] as const;
export const CHIP_STATES = ["draft", "project_root", "folder", "read_only", "missing"] as const;

/** One measured box: held to `want` (a token) in height, and to no overflow when `overflow` is given. */
export type BoxMeasure = { kind: "box"; name: string; height: number; want: number; overflow: number | null };
/** The composer footer at one chat column width. */
export type ChipMeasure = {
  kind: "chip";
  name: string;
  /** The state the chip showed; null when it was not there. */
  state: string | null;
  rowOverflow: number;
  /** The tallest difference between the tops of the row's children: more than a line means one wrapped to a second row. */
  rowSpread: number;
  /** How far the chip sticks out of the row on its left and right, and its height. */
  chipOutside: number;
  chipHeight: number;
  labelHeight: number;
  labelLine: number;
};
/** One external worktree row of the Workspaces tab at one sidebar width: read-only, one chrome row, the badge inside it. */
export type ExternalMeasure = {
  kind: "external";
  name: string;
  height: number;
  want: number;
  overflow: number;
  /** The buttons inside the row: an external row has none. */
  buttons: number;
  /** The "external" badge is a child of the row. */
  badgeInside: boolean;
};
export type Measure = BoxMeasure | ChipMeasure | ExternalMeasure;

/** The failures of the measures, as words; none when every box keeps its size and the footer stays one row. */
export function problemsOf(measures: readonly Measure[]): string[] {
  const problems: string[] = [];
  for (const measure of measures) {
    if (measure.kind === "box") {
      if (Math.abs(measure.height - measure.want) > TOLERANCE) problems.push(`${measure.name} is ${measure.height} tall, not ${measure.want}`);
      if (measure.overflow !== null && measure.overflow > TOLERANCE) problems.push(`${measure.name} overflows by ${measure.overflow}px`);
      continue;
    }
    if (measure.kind === "external") {
      if (Math.abs(measure.height - measure.want) > TOLERANCE) problems.push(`${measure.name} is ${measure.height} tall, not ${measure.want}`);
      if (measure.overflow > TOLERANCE) problems.push(`${measure.name} overflows by ${measure.overflow}px`);
      if (measure.buttons > 0) problems.push(`${measure.name} has ${measure.buttons} button(s): it must be read-only`);
      if (!measure.badgeInside) problems.push(`${measure.name}: no external badge inside the row`);
      continue;
    }
    if (measure.state === null) {
      problems.push(`${measure.name}: no chip`);
      continue;
    }
    if (measure.rowOverflow > TOLERANCE) problems.push(`${measure.name}: the footer row overflows by ${measure.rowOverflow}px`);
    if (measure.rowSpread > measure.chipHeight) problems.push(`${measure.name}: the footer wraps (tops differ by ${measure.rowSpread}px)`);
    if (measure.chipOutside > TOLERANCE) problems.push(`${measure.name}: the chip is ${measure.chipOutside}px outside the footer row`);
    if (measure.labelHeight > measure.labelLine * 1.5) problems.push(`${measure.name}: the chip text wraps (${measure.labelHeight}px tall)`);
  }
  return problems;
}

/** Runs in the page: the two tokens, by a probe div. */
const TOKENS = `(() => {
  const token = (name) => { const probe = document.createElement("div"); probe.style.height = "var(" + name + ")"; document.body.appendChild(probe); const h = probe.getBoundingClientRect().height; probe.remove(); return h; };
  return { chrome: token("--chrome-height"), control: token("--chrome-control-height") };
})()`;

/** Runs in the page: the Workspaces tab rows and its toolbar. */
const TAB_PROBE = `(() => {
  const size = (element) => ({ height: element.getBoundingClientRect().height, overflow: element.scrollWidth - element.clientWidth });
  const list = document.querySelector("ul[aria-label='Workspaces']");
  const panel = document.querySelector("[role=tabpanel][aria-label='Workspaces']");
  if (!list || !panel) return null;
  const header = panel.firstElementChild === list ? null : panel.firstElementChild;
  return {
    header: header ? size(header) : null,
    newButton: (() => { const b = [...panel.querySelectorAll("button")].find((x) => x.textContent.trim() === "New workspace"); return b ? size(b) : null; })(),
    rows: [...list.querySelectorAll(":scope > li")].map((li) => ({ name: li.querySelector("span").textContent.trim(), phase: li.dataset.phase, ...size(li), remove: (() => { const b = li.querySelector("button"); return b ? size(b) : null; })() })),
  };
})()`;

/** Runs in the page: the rows of the "Other worktrees" list, with the Workspaces tab panel set to `width` px (the right sidebar width). */
const EXTERNAL_PROBE = `((width) => {
  const panel = document.querySelector("[role=tabpanel][aria-label='Workspaces']");
  const list = document.querySelector("ul[aria-label='Other worktrees']");
  if (!panel || !list) return null;
  panel.style.width = width + "px"; panel.style.maxWidth = width + "px"; panel.style.flex = "none";
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
    resolve({
      panelWidth: panel.getBoundingClientRect().width,
      rows: [...list.querySelectorAll(":scope > li")].map((li) => ({
        name: li.querySelector("span").textContent.trim(),
        height: li.getBoundingClientRect().height,
        overflow: li.scrollWidth - li.clientWidth,
        buttons: li.querySelectorAll("button").length,
        badgeInside: [...li.children].some((child) => child.textContent.trim() === "external"),
      })),
    });
  })));
})`;

/** Runs in the page: the composer footer, with the chat column set to `width` px. */
const CHIP_PROBE = `((width, wanted) => {
  const chip = [...document.querySelectorAll("[data-slot=task-folder-chip]")].reverse().find((one) => one.getClientRects().length > 0 && one.dataset.state === wanted);
  if (!chip) return null;
  const row = chip.closest("[data-slot=composer-status-row]") || chip.parentElement;
  let column = row;
  while (column && getComputedStyle(column).containerType !== "inline-size") column = column.parentElement;
  if (column) { column.style.width = width + "px"; column.style.maxWidth = width + "px"; column.style.flex = "none"; }
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const rowBox = row.getBoundingClientRect();
    const box = chip.getBoundingClientRect();
    const tops = [...row.children].filter((child) => child.getBoundingClientRect().width > 0).map((child) => child.getBoundingClientRect().top);
    const label = chip.querySelector("span");
    const labelHidden = !label || label.getBoundingClientRect().width === 0;
    resolve({
      state: chip.dataset.state,
      columnWidth: column ? column.getBoundingClientRect().width : null,
      rowHeight: rowBox.height,
      rowOverflow: row.scrollWidth - row.clientWidth,
      rowSpread: tops.length === 0 ? 0 : Math.max(...tops) - Math.min(...tops),
      chipOutside: Math.max(0, rowBox.left - box.left, box.right - rowBox.right),
      chipHeight: box.height,
      chipWidth: box.width,
      labelHeight: labelHidden ? 0 : label.getBoundingClientRect().height,
      labelLine: labelHidden ? 1 : parseFloat(getComputedStyle(label).lineHeight) || label.getBoundingClientRect().height,
      labelShown: !labelHidden,
    });
  })));
})`;

type Seed = { projectId: string; rootSession: string; folderSession: string; readOnlySession: string; missingSession: string };
type Tokens = { chrome: number; control: number };

const stamp = (begin: number): string => `[${((Date.now() - begin) / 1000).toFixed(0)}s]`;

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const url = args.includes("--url") ? args[args.indexOf("--url") + 1]! : "http://localhost:14893";
  const shots = args.includes("--shots") ? args[args.indexOf("--shots") + 1]! : null;
  if (EDGE === undefined) {
    console.log("PENDING: Microsoft Edge not found");
    return 0;
  }
  if (shots !== null) mkdirSync(shots, { recursive: true });
  const begin = Date.now();
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const all: Measure[] = [];
  const say = (line: string): void => console.log(`${stamp(begin)} ${line}`);
  const stale = (step: string): boolean => {
    if (Date.now() - begin <= LIMIT_MS) return false;
    console.error(`STALE: ${step}`);
    return true;
  };
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots !== null) await page.screenshot({ path: `${shots}/${name}.png` });
  };
  const keep = (measure: Measure): void => {
    all.push(measure);
    const bad = problemsOf([measure]);
    if (measure.kind === "external") return;
    if (measure.kind === "box") say(`${measure.name.padEnd(46)} h=${measure.height} (want ${measure.want}) overflow=${measure.overflow ?? "-"} ${bad.length === 0 ? "OK" : "FAIL"}`);
    else say(`${measure.name.padEnd(46)} state=${measure.state} row-overflow=${measure.rowOverflow} spread=${measure.rowSpread} outside=${measure.chipOutside} chip-h=${measure.chipHeight} text-h=${measure.labelHeight} ${bad.length === 0 ? "OK" : "FAIL"}`);
  };
  try {
    let page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(`${url}/?demo&seed=task-folders`);
    await page.waitForFunction(() => (globalThis as { __taskFolderSeed?: unknown }).__taskFolderSeed !== undefined, undefined, { timeout: 30_000 });
    const seed = (await page.evaluate(() => (globalThis as { __taskFolderSeed?: unknown }).__taskFolderSeed)) as Seed;
    const tokens = (await page.evaluate(TOKENS)) as Tokens;
    say(`tokens: --chrome-height=${tokens.chrome} --chrome-control-height=${tokens.control}`);
    // a fresh browser context for each page: the app keeps the opened sessions as tabs in its storage, and each has its own composer
    const open = async (hash: string): Promise<void> => {
      await page.context().close();
      page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
      await page.goto(`${url}/?demo&seed=task-folders`);
      await page.waitForFunction(() => (globalThis as { __taskFolderSeed?: unknown }).__taskFolderSeed !== undefined, undefined, { timeout: 30_000 });
      await page.evaluate((to) => (location.hash = to), hash);
      await page.waitForTimeout(700);
    };

    // (a) the Workspaces tab: a dirty, a busy and a missing folder
    await open(`#/projects/${seed.projectId}/sessions/${seed.rootSession}`);
    await page.getByRole("tab", { name: "Workspaces" }).click();
    await page.waitForSelector("ul[aria-label='Workspaces'] > li", { timeout: 20_000 });
    await page.waitForTimeout(500);
    const tab = (await page.evaluate(TAB_PROBE)) as { header: { height: number; overflow: number } | null; newButton: { height: number; overflow: number } | null; rows: { name: string; phase: string; height: number; overflow: number; remove: { height: number; overflow: number } | null }[] } | null;
    if (tab === null) throw new Error("no Workspaces tab");
    if (tab.header !== null) keep({ kind: "box", name: "workspaces toolbar row", height: tab.header.height, want: tokens.chrome, overflow: tab.header.overflow });
    if (tab.newButton !== null) keep({ kind: "box", name: "workspaces New workspace button", height: tab.newButton.height, want: tokens.control, overflow: tab.newButton.overflow });
    if (!tab.rows.some((row) => row.phase === "missing")) say("FAIL no missing row");
    for (const row of tab.rows) {
      keep({ kind: "box", name: `workspaces row ${row.name.slice(0, 24)} (${row.phase})`, height: row.height, want: tokens.chrome, overflow: row.overflow });
      if (row.remove !== null) keep({ kind: "box", name: `workspaces remove button ${row.name.slice(0, 18)}`, height: row.remove.height, want: tokens.control, overflow: row.remove.overflow });
    }
    await shot(page, "a-workspaces-tab");

    // (a2) the external worktrees (read-only rows) at the sidebar widths
    for (const width of [280, 360, 720]) {
      await page.waitForSelector("ul[aria-label='Other worktrees'] > li", { timeout: 20_000 }).catch(() => undefined);
      const external = (await page.evaluate(`(${EXTERNAL_PROBE})(${width})`)) as { panelWidth: number; rows: { name: string; height: number; overflow: number; buttons: number; badgeInside: boolean }[] } | null;
      if (external === null || external.rows.length === 0) {
        all.push({ kind: "box", name: `external rows w=${width} missing`, height: 0, want: tokens.chrome, overflow: null });
        say(`external rows w=${width}: none FAIL`);
        continue;
      }
      say(`  external rows w=${width}: panel=${external.panelWidth} rows=${external.rows.length}`);
      for (const row of external.rows) {
        const measure: ExternalMeasure = { kind: "external", name: `external row ${row.name.slice(0, 24)} w=${width}`, height: row.height, want: tokens.chrome, overflow: row.overflow, buttons: row.buttons, badgeInside: row.badgeInside };
        all.push(measure);
        const bad = problemsOf([measure]);
        say(`${measure.name.padEnd(46)} h=${row.height} (want ${tokens.chrome}) overflow=${row.overflow} buttons=${row.buttons} badge-inside=${row.badgeInside} ${bad.length === 0 ? "OK" : "FAIL"}`);
      }
      await shot(page, `a2-external-${width}`);
    }
    await open(`#/projects/${seed.projectId}/sessions/${seed.rootSession}`);
    await page.getByRole("tab", { name: "Workspaces" }).click();
    await page.waitForSelector("ul[aria-label='Workspaces'] > li", { timeout: 20_000 });

    // (b) the create dialog: happy path, then a refused device name
    await page.getByRole("button", { name: "New workspace" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor({ timeout: 10_000 });
    await dialog.getByLabel("Workspace name").fill("CON");
    await page.waitForTimeout(300);
    const refusal = await dialog.innerText();
    const refused = /Windows device name/.test(refusal);
    say(`create dialog, name CON: typed refusal shown ${refused ? "OK" : "FAIL"}`);
    if (!refused) all.push({ kind: "box", name: "create dialog refusal text missing", height: 0, want: 40, overflow: null });
    await shot(page, "b-create-refused");
    await dialog.getByLabel("Workspace name").fill("proof-new");
    await page.waitForTimeout(300);
    await shot(page, "b-create-form");
    await dialog.getByRole("button", { name: /^Create/ }).click();
    const row = page.locator("ul[aria-label='Workspaces']:visible li", { hasText: "proof-new" });
    await row.first().waitFor({ timeout: 5_000 }).catch(() => undefined);
    const created = (await row.count()) > 0;
    say(`create dialog, name proof-new: row appears ${created ? "OK" : "FAIL"}`);
    if (!created) all.push({ kind: "box", name: "created folder row missing", height: 0, want: 40, overflow: null });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);

    // (c) the remove dialog on a dirty folder
    await page.getByRole("button", { name: "Remove workspace dirty-wip" }).click();
    const removal = page.getByRole("dialog");
    await removal.waitFor({ timeout: 10_000 });
    await page.waitForTimeout(700);
    const text = await removal.innerText();
    const atRisk = /dirty|uncommitted|at risk/i.test(text);
    say(`remove dialog, dirty-wip: at-risk text shown ${atRisk ? "OK" : "FAIL"}`);
    if (!atRisk) all.push({ kind: "box", name: "remove dialog at-risk text missing", height: 0, want: 40, overflow: null });
    const buttons = await removal.locator("button").evaluateAll((list) => list.map((b) => ({ text: b.textContent?.trim() ?? "", height: b.getBoundingClientRect().height })));
    for (const button of buttons) if (button.text !== "" ) say(`  remove dialog button "${button.text}" h=${button.height}`);
    await shot(page, "c-remove-dirty");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    if (stale("tab and dialogs")) return 1;

    // (d) the composer chip, every state and width
    const sessions: Record<string, string> = {
      draft: `#/projects/${seed.projectId}/new`,
      project_root: `#/projects/${seed.projectId}/sessions/${seed.rootSession}`,
      folder: `#/projects/${seed.projectId}/sessions/${seed.folderSession}`,
      read_only: `#/projects/${seed.projectId}/sessions/${seed.readOnlySession}`,
      missing: `#/projects/${seed.projectId}/sessions/${seed.missingSession}`,
    };
    for (const state of CHIP_STATES) {
      await open(sessions[state]!);
      await page.waitForSelector(`[data-slot=task-folder-chip][data-state='${state}']:visible`, { timeout: 8_000 }).catch(() => undefined);
      for (const width of WIDTHS) {
        const probe = (await page.evaluate(`(${CHIP_PROBE})(${width}, "${state}")`)) as (Omit<ChipMeasure, "kind" | "name" | "state"> & { state: string; columnWidth: number | null; rowHeight: number; labelShown: boolean; chipWidth?: number }) | null;
        const name = `chip ${state} w=${width}`;
        if (probe === null) {
          keep({ kind: "chip", name, state: null, rowOverflow: 0, rowSpread: 0, chipOutside: 0, chipHeight: 0, labelHeight: 0, labelLine: 1 });
        } else {
          if (probe.state !== state) all.push({ kind: "box", name: `chip ${state} w=${width} shows state ${probe.state}`, height: 0, want: 40, overflow: null });
          say(`  ${name}: column=${probe.columnWidth} row-h=${probe.rowHeight} chip-w=${probe.chipWidth ?? "?"} text shown=${probe.labelShown}`);
          keep({ kind: "chip", name, state: probe.state, rowOverflow: probe.rowOverflow, rowSpread: probe.rowSpread, chipOutside: probe.chipOutside, chipHeight: probe.chipHeight, labelHeight: probe.labelHeight, labelLine: probe.labelLine });
        }
        await shot(page, `d-chip-${state}-${width}`);
        if (stale(name)) return 1;
      }
    }

    // (e) the explorer roots of a session bound to a task folder: the root menu lists the worktrees, each with its branch
    await open(sessions.folder!);
    await page.getByRole("tab", { name: "Files" }).click();
    const explorer = page.locator("[data-slot=file-explorer]:visible").last();
    await explorer.waitFor({ timeout: 20_000 });
    await explorer.getByRole("button", { name: "Folder" }).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(500);
    const bar = await explorer.evaluate((root) => {
      const size = (element: Element) => ({ height: element.getBoundingClientRect().height, overflow: element.scrollWidth - element.clientWidth });
      const row = root.firstElementChild!;
      return { row: size(row), buttons: [...row.querySelectorAll("button")].map((button) => ({ name: button.getAttribute("aria-label") ?? "", ...size(button) })) };
    });
    keep({ kind: "box", name: "explorer toolbar row", height: bar.row.height, want: tokens.chrome, overflow: bar.row.overflow });
    for (const button of bar.buttons) keep({ kind: "box", name: `explorer button ${button.name}`, height: button.height, want: tokens.control, overflow: button.overflow });
    await explorer.getByRole("button", { name: "Folder" }).click();
    await page.waitForTimeout(400);
    const roots = await page.getByRole("menuitemradio").allInnerTexts();
    say(`explorer roots of the bound session: ${roots.join(" | ")}`);
    const wanted = roots.length === 2 && roots.every((root) => /^(web|api)-repo \(/.test(root.trim()));
    say(`explorer: the roots are the folder's worktrees (web-repo, api-repo, each with its branch) ${wanted ? "OK" : "FAIL"}`);
    if (!wanted) all.push({ kind: "box", name: "explorer roots are not the task folder's worktrees", height: 0, want: 40, overflow: null });
    await shot(page, "e-explorer-roots");
    await page.keyboard.press("Escape");
    await open(sessions.missing!);
    await page.getByRole("tab", { name: "Files" }).click();
    await page.waitForTimeout(800);
    await shot(page, "e-explorer-missing");
    say(`explorer, missing folder: ${(await page.locator("[data-slot=file-explorer-scroll]:visible").last().innerText()).replace(/\s+/g, " ").slice(0, 120)}`);
  } finally {
    await browser.close();
  }
  const problems = problemsOf(all);
  for (const problem of problems) console.log(`FAIL ${problem}`);
  console.log(problems.length === 0 ? "task folder geometry: every row keeps the chrome sizes and the footer stays one row" : `task folder geometry: ${problems.length} failing`);
  return problems.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  process.exit(await main());
}

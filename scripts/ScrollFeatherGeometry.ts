// `bun scripts/ScrollFeatherGeometry.ts [--url http://localhost:14871] [--only <tab>] [--shots <dir>]`: the scroll fade of a settings table stays inside the scrolling rows, in headless Edge against
// the demo backend (`?demo`). Start the app first, on a port of your own (as in scripts/SettingsScrollGeometry.ts):
//   AGENT_HARNESS_DEV_PORT=14871 bun run --cwd apps/agent-harness-app dev      (in the background, with a log)
//
// A page whose demo list fits the box has no scrollbar and nothing to fade: it reports `no list or nothing to scroll`.
// For each page it scrolls the box to the middle (both edges fade) and, with real pixels, checks that: the scrollbar thumb is there and visible; the stuck header row and the scrollbar track look the
// same with the mask on and with it switched off (so the fade covers neither); and the mask does change the rows (so the fade is on at all). Exit 0 when every check holds, 1 otherwise; a 4 minute limit
// (`STALE: ...`); the browser is always closed.
import { existsSync, mkdirSync } from "node:fs";

import { chromium } from "playwright-core";
import type { Page } from "playwright-core";

const EDGE = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find((path) => existsSync(path));
const TABS = ["tools", "skills", "prompts", "agents", "mcp", "plugins", "folders", "projects"] as const;
const LIMIT_MS = 4 * 60_000;

type Rect = { x: number; y: number; width: number; height: number };
type Probe = { box: boolean; header: Rect | null; thumb: Rect | null; rows: Rect | null; track: Rect | null };

/** Runs in the page: scrolls the viewport to the middle and reports the rectangles to compare. */
const PROBE = `(() => {
  const box = document.querySelector("[data-slot=scroll-pages]");
  if (!box) return { box: false };
  box.scrollTop = Math.max(0, (box.scrollHeight - box.clientHeight) / 2);
  const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
  const frame = box.closest("[data-slot=scroll-area]");
  const header = [...box.querySelectorAll("[data-slot=table-header] th")].find((h) => h.getBoundingClientRect().top <= box.getBoundingClientRect().top + 1);
  const view = box.getBoundingClientRect();
  return {
    box: true,
    header: header ? { x: view.x, y: header.getBoundingClientRect().y, width: view.width - 12, height: header.getBoundingClientRect().height } : null,
    thumb: rect(frame && frame.querySelector("[data-slot=scroll-area-thumb]")),
    track: rect(frame && frame.querySelector("[data-slot=scroll-area-scrollbar]")),
    rows: { x: view.x, y: view.y + (header ? header.getBoundingClientRect().height : 0), width: view.width - 12, height: Math.min(80, view.height - 40) },
  };
})()`;

const same = (a: Buffer, b: Buffer): boolean => a.equals(b);
const clip = (r: Rect): Rect => ({ x: Math.floor(r.x), y: Math.floor(r.y), width: Math.max(1, Math.ceil(r.width)), height: Math.max(1, Math.ceil(r.height)) });

async function maskOff(page: Page, off: boolean): Promise<void> {
  // React owns the inline mask, so switching it off keeps it aside and puts the same value back
  // a script string, like the measuring script above: this file has no DOM types
  await page.evaluate(`((hide) => {
    const box = document.querySelector("[data-slot=scroll-pages]");
    if (hide) {
      box.dataset.keptMask = box.style.maskImage;
      box.style.setProperty("mask-image", "none");
      box.style.setProperty("-webkit-mask-image", "none");
    } else {
      box.style.setProperty("mask-image", box.dataset.keptMask ?? "");
      box.style.setProperty("-webkit-mask-image", box.dataset.keptMask ?? "");
      delete box.dataset.keptMask;
    }
  })(${JSON.stringify(off)})`);
}

async function check(page: Page, tab: string, shots: string | null): Promise<string[]> {
  await page.goto(`${page.url().split("/?")[0]}/?demo#/settings?tab=${tab}`);
  await page.reload();
  try {
    await page.waitForSelector("[data-slot=scroll-pages] table, [data-slot=scroll-pages]", { timeout: 15_000 });
  } catch {
    return ["no list"];
  }
  await page.waitForTimeout(800);
  await page.evaluate(PROBE);
  await page.waitForTimeout(500);
  const probe = (await page.evaluate(PROBE)) as Probe;
  await page.waitForTimeout(300);
  const problems: string[] = [];
  if (!probe.box) return ["no list"];
  if (probe.track === null) return ["no list"];
  if (probe.thumb === null || probe.thumb.width < 2 || probe.thumb.height < 4) problems.push("no visible scrollbar thumb");
  if (shots !== null) await page.screenshot({ path: `${shots}/${tab}.png` });
  const regions: [string, Rect | null][] = [["header", probe.header], ["scrollbar", probe.track]];
  for (const [name, rect] of regions) {
    if (rect === null) { continue; }
    const on = await page.screenshot({ clip: clip(rect) });
    await maskOff(page, true);
    const off = await page.screenshot({ clip: clip(rect) });
    await maskOff(page, false);
    if (!same(on, off)) problems.push(`${name} is masked`);
  }
  if (probe.rows !== null) {
    const on = await page.screenshot({ clip: clip(probe.rows) });
    await maskOff(page, true);
    const off = await page.screenshot({ clip: clip(probe.rows) });
    await maskOff(page, false);
    if (same(on, off)) problems.push("rows are not faded at all");
  }
  return problems;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const url = args.includes("--url") ? args[args.indexOf("--url") + 1]! : "http://localhost:14871";
  const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : undefined;
  const shots = args.includes("--shots") ? args[args.indexOf("--shots") + 1]! : null;
  if (shots !== null) mkdirSync(shots, { recursive: true });
  if (EDGE === undefined) {
    console.log("PENDING: Microsoft Edge not found");
    return 0;
  }
  const begin = Date.now();
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  let failures = 0;
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 600 } });
    await page.goto(`${url}/?demo`);
    for (const tab of TABS.filter((one) => only === undefined || one === only)) {
      const problems = await check(page, tab, shots);
      const failing = problems.filter((one) => one !== "no list");
      if (failing.length > 0) failures++;
      console.log(`[${((Date.now() - begin) / 1000).toFixed(0)}s] ${tab.padEnd(9)} ${problems.includes("no list") ? "no list or nothing to scroll" : failing.length === 0 ? "OK" : `FAIL ${failing.join("; ")}`}`);
      if (Date.now() - begin > LIMIT_MS) {
        console.error("STALE: scroll feather geometry run");
        return 1;
      }
    }
  } finally {
    await browser.close();
  }
  console.log(failures === 0 ? "scroll feather: the fade covers neither the header nor the scrollbar" : `scroll feather: ${failures} failing`);
  return failures === 0 ? 0 : 1;
}

if (import.meta.main) {
  process.exit(await main());
}

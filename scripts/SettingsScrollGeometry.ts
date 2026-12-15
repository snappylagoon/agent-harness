// `bun scripts/SettingsScrollGeometry.ts [--url http://localhost:14871] [--only <tab>]`: the scroll box of every settings page that lists things takes all the height left in the
// settings panel (the card), measured in headless Edge against the demo backend (`?demo`), at three window heights and in list and grid view.
//
// Start the app first, on a port of your own (the script starts and stops nothing but its own browser):
//   AGENT_HARNESS_DEV_PORT=14871 bun run --cwd apps/agent-harness-app dev      (in the background, with a log)
//   bun scripts/SettingsScrollGeometry.ts --url http://localhost:14871
//
// For each page, view and height it checks, in the page itself: the `[data-slot=scroll-pages]` box ends at the inner bottom edge of the `#settings-panel` card (its border box minus its
// border and bottom padding) within 1 px, and the panel itself does not scroll. A page with no list there reports `no list` and is not a failure.
// Exit 0 when every check holds, 1 otherwise; the run has a 4 minute limit (`STALE: ...`) and always closes its browser.
import { existsSync } from "node:fs";

import { chromium } from "playwright-core";

const EDGE = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find((path) => existsSync(path));
/** The settings tabs that hold a collection. */
export const LIST_TABS = ["prompts", "skills", "agents", "mcp", "tools", "models", "plugins", "extensions", "folders", "projects"] as const;
export const HEIGHTS = [600, 800, 1080] as const;
export const VIEWS = ["list", "grid"] as const;
const TOLERANCE = 1;
const LIMIT_MS = 4 * 60_000;

/** Runs in the page: where the scroll box ends against the card's inner bottom edge. */
const PROBE = `(() => {
  const panel = document.getElementById("settings-panel");
  const box = document.querySelector("[data-slot=scroll-pages]");
  if (!panel) return { panel: false };
  const p = panel.getBoundingClientRect(), s = getComputedStyle(panel);
  const inner = p.bottom - parseFloat(s.borderBottomWidth) - parseFloat(s.paddingBottom);
  if (!box) return { panel: true, box: false };
  const b = box.getBoundingClientRect();
  return { panel: true, box: true, gap: inner - b.bottom, boxHeight: b.height, boxScrollHeight: box.scrollHeight, panelScrolls: panel.scrollHeight - panel.clientHeight };
})()`;

type Probe = { panel: boolean; box?: boolean; gap?: number; boxHeight?: number; boxScrollHeight?: number; panelScrolls?: number };

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const url = args.includes("--url") ? args[args.indexOf("--url") + 1]! : "http://localhost:14871";
  const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : undefined;
  if (EDGE === undefined) {
    console.log("PENDING: Microsoft Edge not found");
    return 0;
  }
  const begin = Date.now();
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  let failures = 0;
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    for (const tab of LIST_TABS.filter((one) => only === undefined || one === only)) {
      for (const view of VIEWS) {
        for (const height of HEIGHTS) {
          await page.setViewportSize({ width: 1280, height });
          await page.goto(`${url}/?demo#/settings?tab=${tab}`);
          await page.waitForSelector("#settings-panel", { timeout: 20_000 });
          const toggle = page.getByRole("button", { name: view === "grid" ? "Grid" : "List", exact: true }).first();
          if ((await toggle.count()) > 0) {
            await toggle.click();
          }
          await page.waitForTimeout(700);
          const result = (await page.evaluate(PROBE)) as Probe;
          let verdict: string;
          if (result.box !== true) {
            verdict = "no list";
          } else {
            const ok = Math.abs(result.gap!) <= TOLERANCE && result.panelScrolls! <= TOLERANCE;
            verdict = `${ok ? "OK  " : "FAIL"} gap ${result.gap!.toFixed(1)}px box ${result.boxHeight!.toFixed(0)}px (content ${result.boxScrollHeight}) panel-scroll ${result.panelScrolls}`;
            if (!ok) failures++;
          }
          console.log(`[${((Date.now() - begin) / 1000).toFixed(0)}s] ${tab.padEnd(10)} ${view.padEnd(4)} h=${String(height).padEnd(5)} ${verdict}`);
          if (Date.now() - begin > LIMIT_MS) {
            console.error("STALE: settings scroll geometry run");
            return 1;
          }
        }
      }
    }
  } finally {
    await browser.close();
  }
  console.log(failures === 0 ? "settings scroll geometry: all pages fill the card" : `settings scroll geometry: ${failures} failing`);
  return failures === 0 ? 0 : 1;
}

if (import.meta.main) {
  process.exit(await main());
}

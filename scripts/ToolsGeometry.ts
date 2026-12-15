// `bun scripts/ToolsGeometry.ts [--url http://localhost:14871]`: the rows of the grouped Tools tab keep the shared chrome sizes (`--chrome-height`, `--chrome-control-height` in
// `apps/agent-harness-app/src/theme/tokens.css`), measured in headless Edge against the demo backend (`?demo`), at three window heights and in list and grid view.
//
// Start the app first, on a port of your own (the script starts and stops nothing but its own browser), as in scripts/SettingsScrollGeometry.ts:
//   AGENT_HARNESS_DEV_PORT=14871 bun run --cwd apps/agent-harness-app dev      (in the background, with a log)
//   bun scripts/ToolsGeometry.ts --url http://localhost:14871
//
// In the page it checks that: the toolbar row and the filters row (with the group switcher in it) are `--chrome-height` tall; the switcher is `--chrome-control-height` tall;
// every section heading row is `--chrome-control-height` tall and does not wrap or overflow (its text truncates); and the scroll box still ends at the card's inner bottom edge.
// Exit 0 when every check holds, 1 otherwise; the run has a 3 minute limit (`STALE: ...`) and always closes its browser.
import { existsSync } from "node:fs";

import { chromium } from "playwright-core";

import { HEIGHTS, VIEWS } from "./SettingsScrollGeometry";

const EDGE = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find((path) => existsSync(path));
const TOLERANCE = 1;
const LIMIT_MS = 3 * 60_000;

/** Runs in the page: the measured sizes and the two tokens they are held to. */
const PROBE = `(() => {
  const token = (name) => { const probe = document.createElement("div"); probe.style.height = "var(" + name + ")"; document.body.appendChild(probe); const h = probe.getBoundingClientRect().height; probe.remove(); return h; };
  const region = document.querySelector("section[aria-label='Tool catalogue']");
  if (!region) return { region: false };
  const height = (element) => (element ? element.getBoundingClientRect().height : null);
  const toolbar = region.querySelector("[role=toolbar]");
  const filters = region.querySelector("[role=group][aria-label^='Filters']");
  const select = region.querySelector("select[aria-label='Group']");
  const heads = [...region.querySelectorAll("[data-group] > div:first-child")];
  const panel = document.getElementById("settings-panel");
  const box = region.querySelector("[data-slot=scroll-pages]");
  const gap = panel && box ? (() => { const p = panel.getBoundingClientRect(), s = getComputedStyle(panel); return p.bottom - parseFloat(s.borderBottomWidth) - parseFloat(s.paddingBottom) - box.getBoundingClientRect().bottom; })() : null;
  return {
    region: true,
    chrome: token("--chrome-height"), control: token("--chrome-control-height"),
    toolbar: height(toolbar), filters: height(filters), select: height(select),
    heads: heads.map((head) => ({ height: head.getBoundingClientRect().height, overflow: head.scrollWidth - head.clientWidth })),
    gap,
  };
})()`;

type Probe = { region: boolean; chrome?: number; control?: number; toolbar: number | null; filters: number | null; select: number | null; heads: { height: number; overflow: number }[]; gap: number | null };

/** The failures of one probe, as words; none when every row keeps its size. */
export function problemsOf(probe: Probe): string[] {
  if (!probe.region) return ["no Tools tab"];
  const near = (value: number | null, want: number): boolean => value !== null && Math.abs(value - want) <= TOLERANCE;
  const problems: string[] = [];
  if (!near(probe.toolbar, probe.chrome!)) problems.push(`toolbar ${probe.toolbar} is not ${probe.chrome}`);
  if (!near(probe.filters, probe.chrome!)) problems.push(`filters ${probe.filters} is not ${probe.chrome}`);
  if (probe.select !== null && !near(probe.select, probe.control!)) problems.push(`switcher ${probe.select} is not ${probe.control}`);
  if (probe.heads.length === 0) problems.push("no section heading");
  probe.heads.forEach((head, at) => {
    if (!near(head.height, probe.control!)) problems.push(`heading ${at} is ${head.height} tall, not ${probe.control}`);
    if (head.overflow > TOLERANCE) problems.push(`heading ${at} overflows by ${head.overflow}px`);
  });
  if (probe.gap !== null && Math.abs(probe.gap) > TOLERANCE) problems.push(`the scroll box ends ${probe.gap.toFixed(1)}px from the card's bottom`);
  return problems;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const url = args.includes("--url") ? args[args.indexOf("--url") + 1]! : "http://localhost:14871";
  if (EDGE === undefined) {
    console.log("PENDING: Microsoft Edge not found");
    return 0;
  }
  const begin = Date.now();
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  let failures = 0;
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    for (const view of VIEWS) {
      for (const height of HEIGHTS) {
        await page.setViewportSize({ width: 1280, height });
        await page.goto(`${url}/?demo#/settings?tab=tools`);
        await page.waitForSelector("[data-group]", { timeout: 20_000 });
        const toggle = page.getByRole("button", { name: view === "grid" ? "Grid" : "List", exact: true }).first();
        if ((await toggle.count()) > 0) await toggle.click();
        await page.waitForTimeout(500);
        const problems = problemsOf((await page.evaluate(PROBE)) as Probe);
        if (problems.length > 0) failures++;
        console.log(`[${((Date.now() - begin) / 1000).toFixed(0)}s] ${view.padEnd(4)} h=${String(height).padEnd(5)} ${problems.length === 0 ? "OK" : `FAIL ${problems.join("; ")}`}`);
        if (Date.now() - begin > LIMIT_MS) {
          console.error("STALE: tools geometry run");
          return 1;
        }
      }
    }
  } finally {
    await browser.close();
  }
  console.log(failures === 0 ? "tools geometry: every row keeps the chrome sizes" : `tools geometry: ${failures} failing`);
  return failures === 0 ? 0 : 1;
}

if (import.meta.main) {
  process.exit(await main());
}

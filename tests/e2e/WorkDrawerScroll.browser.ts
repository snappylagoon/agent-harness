import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";

const origin = process.argv[2] ?? "http://127.0.0.1:1420";
const edge = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const browser = await chromium.launch({ executablePath: edge, channel: "msedge", timeout: 15_000 });
const SAMPLE_MS = 3_000;

try {
  const page = await browser.newPage({ viewport: { width: 900, height: 420 } });
  page.setDefaultTimeout(20_000);
  for (const steps of [0, 4, 6, 9]) {
    await page.goto(`${origin}/work-fixture.html?only=working&steps=${steps}`, { waitUntil: "commit" });
    await page.locator("[data-slot=work-drawer-trigger]").first().click();
    await page.locator("[data-slot=turn-spinner]").waitFor();
    await page.waitForTimeout(500);
    const sizes = await page.evaluate(async (ms) => {
      const box = document.querySelector<HTMLElement>("[data-slot=work-drawer-content] [role=region]")!;
      const seen = new Set<string>();
      const start = performance.now();
      await new Promise<void>((done) => {
        const tick = (): void => {
          seen.add(`${box.scrollHeight}/${box.clientHeight}`);
          if (performance.now() - start > ms) done();
          else requestAnimationFrame(tick);
        };
        tick();
      });
      return [...seen];
    }, SAMPLE_MS);
    assert.equal(sizes.length, 1, `steps=${steps}: the scroll size of the open work drawer changed while it ran: ${sizes.join(", ")}`);
    console.log(`PASS work drawer scroll size is stable (${steps} steps): ${sizes[0]}`);
  }
} finally {
  await browser.close();
}

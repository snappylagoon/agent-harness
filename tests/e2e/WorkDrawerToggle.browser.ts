import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";

const origin = process.argv[2] ?? "http://127.0.0.1:1420";
const edge = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const browser = await chromium.launch({ executablePath: edge, channel: "msedge", timeout: 15_000 });
const SAMPLE_MS = 700;
const MIN_HEIGHTS = 5;

type Frame = { readonly header: number; readonly scrollTop: number; readonly max: number; readonly drawer: number };

/** Clicks the newest drawer header and samples every frame for a while. */
async function toggle(page: import("playwright-core").Page): Promise<readonly Frame[]> {
  return await page.evaluate(async (ms) => {
    const viewport = document.querySelector<HTMLElement>("[data-slot=message-scroller-viewport]")!;
    const trigger = [...document.querySelectorAll<HTMLElement>("[data-slot=work-drawer-trigger]")].pop()!;
    const frame = () => ({
      header: trigger.getBoundingClientRect().top,
      scrollTop: viewport.scrollTop,
      max: viewport.scrollHeight - viewport.clientHeight,
      drawer: trigger.closest("[data-slot=work-drawer]")!.getBoundingClientRect().height,
    });
    const frames = [frame()];
    trigger.click();
    const start = performance.now();
    await new Promise<void>((done) => {
      const tick = (): void => {
        frames.push(frame());
        if (performance.now() - start > ms) done();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    return frames;
  }, SAMPLE_MS);
}

/** Nothing may move by itself: the header moves exactly as far as the scroll position, and that changes only when the content got too short for it. */
function assertStill(label: string, frames: readonly Frame[]): void {
  const first = frames[0]!;
  for (const frame of frames) {
    assert.ok(Math.abs(frame.header - (first.header + first.scrollTop - frame.scrollTop)) <= 1, `${label}: the header moved without a scroll (${first.header} -> ${frame.header}, scrollTop ${first.scrollTop} -> ${frame.scrollTop})`);
    assert.ok(Math.abs(frame.scrollTop - Math.min(first.scrollTop, frame.max)) <= 1, `${label}: the view was scrolled (scrollTop ${first.scrollTop} -> ${frame.scrollTop}, max ${frame.max})`);
  }
}

function assertAnimated(label: string, frames: readonly Frame[]): void {
  const heights = new Set(frames.map((frame) => Math.round(frame.drawer)));
  assert.ok(heights.size >= MIN_HEIGHTS, `${label}: the drawer jumped (${heights.size} heights: ${[...heights].join(", ")})`);
}

try {
  const page = await browser.newPage({ viewport: { width: 900, height: 520 } });
  page.setDefaultTimeout(20_000);
  for (const steps of [0, 4, 9]) {
    await page.goto(`${origin}/work-fixture.html?only=working&steps=${steps}&pad=3`, { waitUntil: "commit" });
    await page.locator("[data-slot=work-drawer-trigger]").last().waitFor();
    await page.waitForTimeout(1200);
    const open = await toggle(page);
    assertStill(`steps=${steps} open`, open);
    assertAnimated(`steps=${steps} open`, open);
    await page.waitForTimeout(500);
    const close = await toggle(page);
    assertStill(`steps=${steps} close`, close);
    assertAnimated(`steps=${steps} close`, close);
    console.log(`PASS work drawer opens and closes without moving the transcript, and animates (${steps} steps)`);
  }
} finally {
  await browser.close();
}

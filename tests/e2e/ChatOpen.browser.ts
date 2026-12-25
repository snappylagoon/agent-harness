import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";

// Records every animation frame while the open fixture loads (a placeholder, then 30 turns with code blocks) and counts what a person would SEE:
// frames drawn (not hidden) whose bottom is not at the end, and frames where the drawn content moved. Run: bun tests/e2e/ChatOpen.browser.ts <origin>
const origin = process.argv[2] ?? "http://127.0.0.1:1420";
const edge = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const browser = await chromium.launch({ executablePath: edge, channel: "msedge", timeout: 15_000 });
const RUNS = 5;
const SETTLE_AFTER_MS = 1500;

type Frame = { readonly at: number; readonly turns: number; readonly drawn: boolean; readonly distance: number; readonly scrollTop: number; readonly scrollHeight: number };
type Result = { readonly wrong: number; readonly moves: number; readonly firstDrawnAtEnd: number | null; readonly lastChange: number };

async function record(page: import("playwright-core").Page, query: string): Promise<Result> {
  await page.addInitScript(() => {
    const frames: Frame[] = [];
    (window as unknown as { __frames: Frame[] }).__frames = frames;
    const begin = performance.now();
    const tick = (): void => {
      const viewport = document.querySelector<HTMLElement>("[data-slot=message-scroller-viewport]");
      if (viewport !== null) {
        const drawn = getComputedStyle(viewport).visibility !== "hidden" && !viewport.hasAttribute("data-pending-scroll");
        frames.push({ at: performance.now() - begin, turns: viewport.querySelectorAll("[data-turn]").length, drawn, distance: viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop, scrollTop: viewport.scrollTop, scrollHeight: viewport.scrollHeight });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.goto(`${origin}/open-fixture.html?${query}`, { waitUntil: "commit" });
  await page.waitForFunction(() => document.querySelectorAll("[data-turn]").length > 0);
  await page.waitForTimeout(SETTLE_AFTER_MS);
  const frames = await page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);
  const withTurns = frames.filter((frame) => frame.turns > 0);
  const drawn = withTurns.filter((frame) => frame.drawn);
  const wrong = drawn.filter((frame) => frame.distance > 8).length;
  let moves = 0;
  for (let at = 1; at < drawn.length; at += 1) {
    if (Math.abs(drawn[at]!.scrollTop - drawn[at - 1]!.scrollTop) > 1 || Math.abs(drawn[at]!.scrollHeight - drawn[at - 1]!.scrollHeight) > 1) moves += 1;
  }
  const first = withTurns[0]!.at;
  const changing = withTurns.filter((frame) => frame.distance > 2 || Math.abs(frame.scrollTop - withTurns[withTurns.length - 1]!.scrollTop) > 2);
  return { wrong, moves, firstDrawnAtEnd: drawn[0] === undefined ? null : Math.round(drawn[0].at - first), lastChange: changing.length === 0 ? 0 : Math.round(changing[changing.length - 1]!.at - first) };
}

const median = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

/** A newest turn with 50 code blocks: few are editors at once, and the ones above become editors on the way up without changing a height. */
async function heavyTurn(): Promise<void> {
  const page = await browser.newPage({ viewport: { width: 500, height: 700 } });
  page.setDefaultTimeout(20_000);
  await page.goto(`${origin}/open-fixture.html?n=30&blocks=50`);
  await page.waitForSelector(".cm-editor");
  await page.waitForTimeout(SETTLE_AFTER_MS);
  const seen = await page.evaluate(async () => {
    const viewport = document.querySelector<HTMLElement>("[data-slot=message-scroller-viewport]")!;
    const last = [...viewport.querySelectorAll<HTMLElement>("[data-turn]")].at(-1)!;
    const editors = (): number => last.querySelectorAll(".cm-editor").length;
    const atOpen = editors();
    const height = viewport.scrollHeight;
    viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
    while (viewport.scrollTop > last.offsetTop) {
      viewport.scrollTop -= 500;
      await new Promise((done) => setTimeout(done, 80));
    }
    return { atOpen, after: editors(), heightChange: viewport.scrollHeight - height };
  });
  console.log("heavy turn", JSON.stringify(seen));
  assert.ok(seen.atOpen < 10 && seen.after > 40, "code blocks become editors near what is seen");
  assert.ok(Math.abs(seen.heightChange) <= 1, "hydrating a block changes no height");
  await page.close();
}

try {
  await heavyTurn();
  const summary: Record<string, { wrong: number; moves: number; firstDrawn: number; settled: number }> = {};
  for (const [label, query] of [["before, warm", "gate=0&measured=0&warm=1"], ["after, warm", "gate=1&measured=1&warm=1"], ["before, cold", "gate=0&measured=0&warm=0"], ["after, cold", "gate=1&measured=1&warm=0"]] as const) {
    const results: Result[] = [];
    for (let run = 0; run < RUNS; run += 1) {
      const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
      page.setDefaultTimeout(20_000);
      results.push(await record(page, query));
      await page.close();
    }
    summary[label] = { wrong: median(results.map((one) => one.wrong)), moves: median(results.map((one) => one.moves)), firstDrawn: median(results.map((one) => one.firstDrawnAtEnd ?? 9999)), settled: median(results.map((one) => one.lastChange)) };
    console.log(label, JSON.stringify(results));
  }
  console.table(summary);
  const after = summary["after, warm"]!;
  assert.ok(after.wrong <= summary["before, warm"]!.wrong, "the gate made it worse");
  assert.equal(after.wrong, 0, `frames drawn while the bottom was not at the end: ${after.wrong}`);
  assert.ok(after.moves <= 1, `the drawn chat moved ${after.moves} times after it was shown`);
} finally {
  await browser.close();
}

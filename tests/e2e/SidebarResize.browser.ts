import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import type { Locator } from "playwright-core";

async function main(): Promise<void> {
  const origin = process.argv[2] ?? "http://localhost:1442";
  const edge = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
  assert.ok(edge, "installed Edge is required");
  const browser = await chromium.launch({ executablePath: edge, headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], timeout: 15_000 });
  const started = Date.now();
  const deadline = setTimeout(() => { console.error("STALE: sidebar resize browser probe"); void browser.close(); process.exitCode = 1; }, 110_000);
  const log = (label: string, value?: unknown) => console.log(`${((Date.now() - started) / 1000).toFixed(1)}s ${label}`, value ?? "");
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
    page.setDefaultTimeout(15_000);
    await page.goto(`${origin}/?demo`);
    const left = page.locator("[data-resize-handle=left]");
    await left.waitFor();
    const box = async (target: Locator) => { const r = await target.boundingBox(); assert.ok(r); return r; };
    const idle = async (target: Locator) => { await page.mouse.move(800, 700); await target.scrollIntoViewIfNeeded(); assert.equal((await box(target)).width, 2); return await box(target); };
    const hover = async (target: Locator) => {
      const r = await idle(target);
      await page.mouse.move(r.x + 1, 200);
      const expanded = await box(target);
      assert.equal(expanded.width, 16);
      assert.equal(expanded.x + expanded.width / 2, r.x + 1, "expansion keeps the edge centered");
      return expanded;
    };
    const r = await idle(left);
    const edgeX = r.x + 1;
    await page.locator("[data-slot=sidebar-chats]").evaluate((el) => {
      const filler = document.createElement("div");
      filler.style.height = "4000px";
      filler.dataset.resizeProbe = "overflow";
      el.append(filler);
      el.scrollTop = 0;
    });
    const scroll = page.locator("[data-slot=sidebar-chats]");
    const scrollBox = await box(scroll);
    const scrollbarX = scrollBox.x + scrollBox.width - 3;
    const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute("data-slot"), { x: scrollbarX, y: scrollBox.y + 10 });
    log("idle geometry", { scrollBox, rail: r, scrollbarHit: hit });
    assert.equal(hit, "sidebar-chats");
    await page.mouse.move(scrollbarX, scrollBox.y + 10);
    assert.equal((await box(left)).width, 2, "scrollbar hover does not expand the rail");
    await page.mouse.down();
    await page.mouse.move(scrollbarX, scrollBox.y + 100, { steps: 10 });
    await page.mouse.up();
    const scrollTop = await scroll.evaluate(el => el.scrollTop);
    assert.ok(scrollTop > 0, "native scrollbar thumb can be dragged");
    assert.equal(await left.getAttribute("aria-valuenow"), "256");
    log("idle scrollbar hit and native thumb drag", { edgeX, scrollbarX, scrollTop });
    log("hover expansion", await hover(left));
    await page.mouse.move(edgeX + 6, 200);
    assert.equal((await box(left)).width, 16, "expanded band remains hovered");
    await idle(left);
    await hover(left);
    await left.evaluate(el => el.addEventListener("pointerdown", e => { (el as HTMLElement).dataset.probePointer = String((e as PointerEvent).pointerId); }));
    await page.mouse.down();
    await page.mouse.move(1000, 450, { steps: 8 });
    const clamped = await box(left);
    assert.ok(1000 > clamped.x + clamped.width, "pointer is outside the actual handle after reaching its width limit");
    const captured = await left.evaluate(el => el.hasPointerCapture(Number((el as HTMLElement).dataset.probePointer)));
    assert.ok(captured, "capture survives movement outside the band");
    await page.mouse.move(edgeX + 140, 450, { steps: 8 });
    await page.mouse.up();
    assert.equal(await left.getAttribute("aria-valuenow"), "396");
    await page.waitForFunction(() => !document.querySelector("[data-resizing], [data-slot=resize-drag-overlay]"));
    log("drag outside band committed with capture", { captured, outsidePointerX: 1000, clampedHandle: clamped, width: 396 });
    for (const end of ["Escape", "pointercancel", "lostpointercapture"]) {
      await hover(left);
      await page.mouse.down();
      await page.mouse.move(edgeX + 80, 450, { steps: 4 });
      if (end === "Escape") await page.keyboard.press("Escape");
      else await left.evaluate((el, type) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: Number((el as HTMLElement).dataset.probePointer) })), end);
      await page.mouse.up();
      await page.waitForFunction(() => !document.querySelector("[data-resizing], [data-slot=resize-drag-overlay]"));
      assert.equal(await left.getAttribute("aria-valuenow"), "396");
      await idle(left);
      log(`cancel ${end} restores width and idle hitbox`);
    }
    await left.focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await left.getAttribute("aria-valuenow"), "412");
    await left.dblclick();
    assert.equal(await left.getAttribute("aria-valuenow"), "256");
    log("left keyboard and double click reset");
    await page.evaluate(() => { window.location.hash = "#/projects"; });
    await page.getByLabel("New project", { exact: true }).click();
    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Resize geometry");
    await page.getByRole("button", { name: "Create project", exact: true }).click();
    const right = page.locator("[data-resize-handle=right]");
    await right.waitFor();
    log("right hover expansion", await hover(right));
    await right.focus();
    await page.keyboard.press("ArrowLeft");
    assert.equal(await right.getAttribute("aria-valuenow"), "336");
    await right.dblclick();
    assert.equal(await right.getAttribute("aria-valuenow"), "320");
    await hover(right);
    await page.mouse.down();
    await page.mouse.move(1000, 450, { steps: 5 });
    await page.mouse.up();
    assert.equal(await right.getAttribute("aria-valuenow"), "440");
    await page.waitForFunction(() => !document.querySelector("[data-resizing]"));
    await idle(right);
    log("right drag, keyboard and reset preserved");
    for (const [row, control] of [[40, 32], [48, 36]]) {
      await page.evaluate(({row, control}) => { document.documentElement.style.setProperty("--chrome-height", `${row}px`); document.documentElement.style.setProperty("--chrome-control-height", `${control}px`); }, {row: row!, control: control!});
      assert.equal((await box(page.locator("[data-slot=sidebar-header]"))).height, row);
      assert.equal((await box(page.locator("[data-slot=right-sidebar-header]"))).height, row);
      assert.equal((await box(page.getByRole("searchbox", { name: "Search session list" }))).height, control);
      await idle(left);
      await hover(left);
      log("chrome token geometry", { row, control });
    }
    await page.setViewportSize({width:700,height:800});
    assert.equal(await left.count(), 0, "mobile sheet owner has no desktop left rail");
    log("PASS sidebar resize geometry");
  } finally { clearTimeout(deadline); await browser.close(); }

}

if (import.meta.main) {
  try { await main(); process.exit(0); }
  catch (error) { console.error(error); process.exit(1); }
}

// Ghost glyphs in the terminal pane (old characters drawn over the new ones after a resize while the shell redraws). Deterministic, no model. In the real window the
// shell prints numbered lines wider than the pane (they wrap, like an error record) while the pane (the window width) and the host (`terminals.resize`, as another
// client would) change the size several times. Then two things are measured, apart:
//   1. the grid of the pane's screen (`aghSize`) is the size of the host's pty (`terminals.get`): a screen of another width than the shell draws the shell's
//      redraws (ConPTY, PSReadLine) at the wrong columns, which is the overlap people see;
//   2. the canvas shows what the buffer holds: the pane region is captured, the renderer's cache is dropped and every row drawn again (`aghRepaint`), the region is
//      captured again, and the two captures may differ only where the cursor blinks (a stale glyph is a larger difference).
import { join } from "node:path";
import type { Page } from "playwright-core";

import { connectClient } from "./Client";
import { assert, goTo, launch, newRun, runSpec } from "./Steps";
import { palette, panes, waitFor } from "./support/Index";

const NARROW = 520; // window widths (px): the pane is about half of it
const WIDE = 1365;
const HOST_SIZES = [[141, 31], [88, 24], [141, 31], [88, 24], [120, 28]] as const;
const CURSOR_BOX = { width: 24, height: 32 }; // the bounding box of a blinking cursor cell, with room; a stale row is wider than this

// The code that runs in the page is a string, not a function: the test project's tsconfig has no DOM lib (see support/Chat.ts and DockFit.webview2.ts).
// A string given to evaluate is an expression (a function there comes back as undefined), so each snippet is called here with its argument.
const terminal = (page: Page) => page.locator("[data-terminal-id]").first();
const inTerminal = <T>(page: Page, code: string): Promise<T> => page.evaluate<T>(`(${code})(document.querySelector("[data-terminal-id]"))`);
const inPage = <T>(page: Page, code: string, arg: unknown): Promise<T> => page.evaluate<T>(`(${code})(${JSON.stringify(arg)})`);
const gridOf = (page: Page): Promise<{ cols: number; rows: number } | null> => inTerminal(page, "(frame) => frame.aghSize?.() ?? null");
const screenOf = (page: Page): Promise<string> => inTerminal(page, '(frame) => frame.aghText?.() ?? ""');

/** Long lines that wrap in a narrow pane, then a product the typed text does not hold (the marker that the output ended). */
const FLOOD: Readonly<Record<string, string>> = {
  powershell: '1..40 | % { "LINE$_ " + ("x" * 150) }; 7010*3',
  pwsh: '1..40 | % { "LINE$_ " + ("x" * 150) }; 7010*3',
};
const FLOOD_END = "21030";

/** The screen text has not changed for 1.5 s (a resize may garble the marker, so the end of the output is not read from it). */
async function settled(page: Page): Promise<void> {
  let last = "";
  let since = Date.now();
  await waitFor(async () => {
    const now = await screenOf(page);
    if (now !== last) {
      [last, since] = [now, Date.now()];
    }
    return Date.now() - since > 1_500;
  }, 30_000, "the screen stops changing");
}

async function flood(page: Page, kind: string): Promise<void> {
  await terminal(page).locator("[data-slot=terminal-screen]").click();
  await page.keyboard.type(FLOOD[kind] ?? "echo $((7010*3))");
  await page.keyboard.press("Enter");
}

/** The pixels of the pane's screen differ between two captures by at most a cursor cell: the box (px) that holds the differing pixels, null when none differ. */
async function diffBox(page: Page, before: Buffer, after: Buffer): Promise<{ width: number; height: number; count: number } | null> {
  return inPage<{ width: number; height: number; count: number } | null>(page, DIFF, [before.toString("base64"), after.toString("base64")]);
}

const DIFF = `async ([one, two]) => {
  const load = async (b64) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, bitmap.width, bitmap.height);
  };
  const [a, b] = [await load(one), await load(two)];
  let [minX, minY, maxX, maxY, count] = [a.width, a.height, -1, -1, 0];
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const at = (y * a.width + x) * 4;
      if (Math.abs(a.data[at] - b.data[at]) + Math.abs(a.data[at + 1] - b.data[at + 1]) + Math.abs(a.data[at + 2] - b.data[at + 2]) > 24) {
        count++;
        [minX, minY, maxX, maxY] = [Math.min(minX, x), Math.min(minY, y), Math.max(maxX, x), Math.max(maxY, y)];
      }
    }
  }
  return count === 0 ? null : { width: maxX - minX + 1, height: maxY - minY + 1, count };
}`;

type Look = { outline: string; shadow: string; border: string; opacity: string } | null;
type Style = { frame: Look; header: Look; xterm: Look; overlay: Look; inside: boolean };
type Geometry = {
  scrolled: number[];
  left: number;
  top: number;
  mountInsideArea: boolean;
  bar: { rightGap: number; topGap: number; heightGap: number; insideXterm: boolean } | null;
};

/** What a focus indicator is made of, read from the page: outline, shadow and border of the frame, header and xterm, and the focus overlay's box against the pane's. */
const STYLE = `(frame) => {
  const look = (element) => {
    if (element === null) {
      return null;
    }
    const style = getComputedStyle(element);
    return { outline: style.outlineStyle === "none" ? "none" : style.outlineWidth + " " + style.outlineStyle, shadow: style.boxShadow, border: style.borderWidth, opacity: style.opacity };
  };
  const rect = (element) => element?.getBoundingClientRect() ?? null;
  const group = frame.closest("[data-pane-id]");
  const overlay = frame.querySelector("[data-slot=terminal-focus]");
  const [o, g] = [rect(overlay), rect(group)];
  return {
    frame: look(frame),
    header: look(frame.querySelector("[data-slot=terminal-header]")),
    xterm: look(frame.querySelector(".xterm")),
    overlay: look(overlay),
    inside: o !== null && g !== null && o.left >= g.left - 0.5 && o.top >= g.top - 0.5 && o.right <= g.right + 0.5 && o.bottom <= g.bottom + 0.5,
  };
}`;
const styleOf = (page: Page): Promise<Style> => inTerminal(page, STYLE);

/** The geometry of the screen inside its pane, read from the page: nothing scrolled sideways, the grid starts at the area's left edge, the scrollbar sits on the right edge of the grid and spans its height. */
const GEOMETRY = `(frame) => {
  const area = frame.querySelector("[data-slot=terminal-screen]");
  const mount = area.firstElementChild;
  const xterm = frame.querySelector(".xterm");
  const bar = frame.querySelector(".xterm-scrollable-element > .scrollbar.vertical");
  const [a, m, x] = [area.getBoundingClientRect(), mount.getBoundingClientRect(), xterm.getBoundingClientRect()];
  const b = bar?.getBoundingClientRect() ?? null;
  return {
    scrolled: [area.scrollLeft, area.scrollTop, mount.scrollLeft, mount.scrollTop, xterm.scrollLeft],
    left: x.left - m.left,
    top: x.top - m.top,
    mountInsideArea: m.left >= a.left && m.top >= a.top && m.right <= a.right && m.bottom <= a.bottom,
    bar: b === null ? null : { rightGap: x.right - b.right, topGap: b.top - x.top, heightGap: x.height - b.height, insideXterm: b.right <= x.right + 1 && b.left >= x.left - 1 },
  };
}`;
const geometryOf = (page: Page): Promise<Geometry> => inTerminal(page, GEOMETRY);

const EDGES = `async ([b64, color]) => {
  const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d");
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const bg = context.getImageData(0, 0, 1, 1).data;
  context.drawImage(bitmap, 0, 0);
  const image = context.getImageData(0, 0, bitmap.width, bitmap.height);
  let far = 0;
  for (const y of [0, 1, 2, bitmap.height - 3, bitmap.height - 2, bitmap.height - 1]) {
    for (let x = 12; x < bitmap.width - 24; x++) {
      const at = (y * bitmap.width + x) * 4;
      // near-black on a light background, light on a dark one; the focus ring (a mid grey, 2 px) is neither
      const [lo, hi] = [Math.max(image.data[at], image.data[at + 1], image.data[at + 2]), Math.min(image.data[at], image.data[at + 1], image.data[at + 2])];
      far += (Math.max(bg[0], bg[1], bg[2]) > 150 && lo < 60) || (Math.max(bg[0], bg[1], bg[2]) < 100 && hi > 200) ? 1 : 0;
    }
  }
  return far;
}`;

/** Black bars: near-black pixels (light theme; light ones in the dark theme) along the top and bottom edge of the screen area (a shadow or a padding drawn black). */
async function edgeBars(page: Page, png: Buffer): Promise<number> {
  const background = await inTerminal<string>(page, '(frame) => getComputedStyle(frame.querySelector("[data-slot=terminal-screen]")).backgroundColor');
  return inPage<number>(page, EDGES, [png.toString("base64"), background]);
}

type Fill = { inner: { width: number; height: number }; screen: { width: number; height: number }; rowHeight: number };
const FILL = `(frame) => {
  const area = frame.querySelector("[data-slot=terminal-screen]");
  const screen = frame.querySelector(".xterm-screen");
  const inner = { width: area.clientWidth - 8, height: area.clientHeight - 8 }; // the screen's own 4 px padding (.xterm) is inside the area
  return { inner, screen: { width: screen.offsetWidth, height: screen.offsetHeight }, rowHeight: screen.offsetHeight / (frame.aghSize?.().rows ?? 1) };
}`;

async function assertScreenSound(page: Page, label: string, options: { fits: boolean }): Promise<void> {
  const g = await geometryOf(page);
  assert(g.scrolled.every((n) => n === 0), `${label}: something scrolled sideways or down (the first columns would be cut off): ${JSON.stringify(g)}`);
  assert(g.mountInsideArea && Math.abs(g.left) <= 6 && Math.abs(g.top) <= 6, `${label}: the grid does not start at the area's corner: ${JSON.stringify(g)}`);
  if (options.fits && g.bar !== null) {
    assert(g.bar.insideXterm && Math.abs(g.bar.rightGap) <= 2 && Math.abs(g.bar.topGap) <= 2 && Math.abs(g.bar.heightGap) <= 2, `${label}: the scrollbar is not on the grid's right edge over its full height: ${JSON.stringify(g)}`);
  }
  const bars = await edgeBars(page, await terminal(page).locator("[data-slot=terminal-screen]").screenshot());
  assert.equal(bars, 0, `${label}: ${bars} pixels along the top and bottom edge are not the background (a black bar)`);
}

await runSpec("terminal-ghost", async (checks) => {
  const run = newRun("terminal-ghost");
  const desktop = await launch("terminal-ghost", run);
  const page = desktop.page;
  const app = await connectClient(page);
  const chat = (await app.client.sessions.create({ title: "Ghost chat" })).session.id;
  const kind = (await app.client.terminals.shells()).items[0]?.kind ?? "sh";
  let id = "";
  const shot = async (name: string): Promise<void> => {
    const file = join(run.root, `${name}.png`);
    await page.screenshot({ path: file });
    console.log(`screenshot ${file}`);
  };
  const hostSize = async () => {
    const got = await app.client.terminals.get({ id });
    return { cols: got.cols, rows: got.rows };
  };
  const sameGrid = async (label: string): Promise<void> => {
    await waitFor(async () => JSON.stringify(await gridOf(page)) === JSON.stringify(await hostSize()), 10_000, `${label}: the screen grid ${JSON.stringify(await gridOf(page))} is the pty size ${JSON.stringify(await hostSize())}`);
  };

  await checks.check("a terminal opens beside the chat", async () => {
    await page.setViewportSize({ width: WIDE, height: 800 });
    await goTo(page, `#/sessions/${chat}`);
    await panes(page).first().waitFor({ state: "visible", timeout: 30_000 });
    await palette(page, "New terminal here");
    await terminal(page).waitFor({ state: "visible", timeout: 30_000 });
    id = (await terminal(page).getAttribute("data-terminal-id")) ?? "";
    assert(id !== "", "the pane has no terminal id");
    await waitFor(async () => (await terminal(page).getAttribute("data-terminal-phase")) === "live", 30_000, "the terminal is live");
    await sameGrid("at the start");
  });
  await checks.check("the window narrow and wide again while the shell prints wrapped lines: the screen keeps the size of the pty", async () => {
    await flood(page, kind);
    for (const width of [NARROW, WIDE, 900, NARROW, WIDE, 700, NARROW]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(250);
    }
    await waitFor(async () => (await screenOf(page)).includes(FLOOD_END), 30_000, `the end marker ${FLOOD_END}`);
    await shot("after-window");
    await sameGrid("after the window changed");
    await assertScreenSound(page, "after the window changed", { fits: true });
  });
  await checks.check("the grid fills the screen area (cols and rows from the fit)", async () => {
    await page.setViewportSize({ width: WIDE, height: 800 });
    await page.waitForTimeout(800);
    const fill = await inTerminal<Fill>(page, FILL);
    assert(fill.inner.height - fill.screen.height < fill.rowHeight + 1 && fill.screen.height <= fill.inner.height + 1, `the rows do not fill the area: ${JSON.stringify(fill)}`);
    assert(fill.inner.width - fill.screen.width < 40 && fill.screen.width <= fill.inner.width + 1, `the columns do not fill the area: ${JSON.stringify(fill)}`);
  });
  await checks.check("the host sets the size several times while the shell prints: the screen follows it", async () => {
    await flood(page, kind);
    for (const [cols, rows] of HOST_SIZES) {
      await app.client.terminals.resize({ id, cols, rows, intent: "claim" });
      await page.waitForTimeout(200);
    }
    await settled(page);
    await shot("after-host-sizes");
    await sameGrid("after the host's sizes");
    await assertScreenSound(page, "after the host's sizes", { fits: false });
  });
  await checks.check("one focus indicator, inside the group, in the focused terminal only; nothing else has an outline or a shadow", async () => {
    await terminal(page).locator("[data-slot=terminal-screen]").click();
    const focused = await styleOf(page);
    await page.getByRole("textbox", { name: "Message", exact: true }).first().click();
    const away = await styleOf(page);
    for (const [name, seen] of [["focused", focused], ["unfocused", away]] as const) {
      assert(seen.inside, `${name}: the focus overlay lies outside the group: ${JSON.stringify(seen)}`);
      for (const part of [seen.frame, seen.header, seen.xterm]) {
        assert(part !== null && part.outline === "none" && part.shadow === "none", `${name}: a stray outline or shadow ${JSON.stringify(seen)}`);
      }
    }
    const widths = [...String(focused.overlay?.shadow).matchAll(/(\d+(?:\.\d+)?)px inset/g)].map((one) => Number(one[1]));
    assert(widths.length === 1 && (widths[0] ?? Infinity) <= 2, `the ring is not one thin inset line: ${JSON.stringify(focused.overlay)}`);
    const lightness = Number(/(?:lab|oklab|lch|oklch)\((\d+(?:\.\d+)?)/.exec(String(focused.overlay?.shadow).split("inset")[0]?.split(",").slice(-1)[0] ?? "")?.[1] ?? "NaN");
    assert(!(lightness < 25), `the ring is near-black (a theme token, not primary): ${JSON.stringify(focused.overlay)}`);
    assert(focused.overlay?.opacity === "1" && focused.overlay.shadow !== "none", `the focused terminal shows no ring: ${JSON.stringify(focused.overlay)}`);
    assert(away.overlay?.opacity === "0", `the unfocused terminal shows a ring: ${JSON.stringify(away.overlay)}`);
  });
  await checks.check("the canvas shows the buffer: drawing every row again changes nothing beyond the cursor", async () => {
    await page.waitForTimeout(1_000);
    const area = terminal(page).locator("[data-slot=terminal-screen]");
    const before = await area.screenshot();
    await inTerminal(page, "(frame) => frame.aghRepaint?.()");
    await page.waitForTimeout(500);
    const after = await area.screenshot();
    const box = await diffBox(page, before, after);
    assert(box === null || (box.width <= CURSOR_BOX.width && box.height <= CURSOR_BOX.height), `the canvas held stale pixels: ${JSON.stringify(box)} differ after a repaint`);
  });
}, { keepGoing: true });

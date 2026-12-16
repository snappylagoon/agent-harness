// Opt-in live proof of dictation in a browser engine with a FAKE microphone (docs/DICTATION.md, "Live proof in the UI"). Not run by any test or golden tier.
//
//   bun scripts/DictationLive.ts --app <url of the app> --api <url of a running host> --token <token> --wav <16 kHz mono PCM16 wav> [--shots <dir>] [--expect "<words>"] [--browser msedge|chromium] [--scenario success|failure] [--cause <text the failure toast must hold>]
//
// It opens the app on that host (`?api=...&token=...`), starts Chromium with a fake audio device that plays the wav (--use-file-for-fake-audio-capture), checks the composer's mic button
// and Settings > Voice, presses the mic, waits for the transcript in the composer and saves a screenshot per step. It starts and stops nothing but its own browser (by pid).
// The host (a compiled sidecar on a temp data dir with the model copied in) and the dev server of the app are started by the caller; see the doc for the exact commands.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { chromium } from "playwright-core";
import type { Page } from "playwright-core";

const args = process.argv.slice(2);
const arg = (name: string, fallback?: string): string => {
  const at = args.indexOf(`--${name}`);
  const value = at >= 0 ? args[at + 1] : fallback;
  if (value === undefined) throw new Error(`missing --${name}`);
  return value;
};
const appUrl = arg("app");
const api = arg("api");
const token = arg("token");
const wav = resolve(arg("wav"));
const shots = resolve(arg("shots", "dictation-live-shots"));
const plain = (text: string): string => text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
const expectWords = plain(arg("expect", "ask not what your country can do for you"));
const channel = arg("browser", "msedge");
/** success: the host has engine, catalogue and model, the transcript must land. failure: the host cannot transcribe (for example no model catalogue), the toast must name the cause. */
const Scenario = { Success: "success", Failure: "failure" } as const;
const scenario = arg("scenario", Scenario.Success);
const failureCause = arg("cause", "no provider");
mkdirSync(shots, { recursive: true });

const started = Date.now();
const log = (line: string): void => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${line}`);
const stale = (what: string): never => {
  console.error(`STALE: ${what}`);
  process.exit(2);
};
const failures: string[] = [];
const check = (name: string, ok: boolean, detail = ""): void => {
  log(`${ok ? "ok" : "FAIL"} ${name}${detail === "" ? "" : ` (${detail})`}`);
  if (!ok) failures.push(name);
};
let step = 0;
const shot = async (page: Page, name: string): Promise<void> => {
  step += 1;
  const file = join(shots, `${String(step).padStart(2, "0")}-${name}.png`);
  await page.screenshot({ path: file });
  log(`screenshot ${file}`);
};

const browser = await chromium.launch({
  channel,
  headless: false,
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${wav}`, "--autoplay-policy=no-user-gesture-required"],
});
const timer = setTimeout(() => stale("dictation live proof ran over 4 minutes"), 240_000);
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ["microphone"] });
  const page = await context.newPage();
  const consoleLines: string[] = [];
  page.on("console", (message) => consoleLines.push(`${message.type()}: ${message.text()}`));
  await page.goto(`${appUrl}/?api=${encodeURIComponent(api)}&token=${encodeURIComponent(token)}`);
  await page.getByRole("link", { name: "New session" }).or(page.getByRole("button", { name: "New session" })).first().click({ timeout: 30_000 });
  await page.waitForSelector("textarea, [contenteditable=true]", { timeout: 60_000 }).catch(async (error) => {
    await shot(page, "app-did-not-load");
    throw error;
  });
  await shot(page, "app-loaded");

  const mic = page.locator("button[data-phase]");
  await mic.first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => undefined);
  const present = (await mic.count()) > 0;
  check("mic button is in the composer and ready", present && (await mic.first().isEnabled()));
  await shot(page, "composer-with-mic");
  if (!present) {
    log(`setup button: ${(await page.locator("button[data-setup]").count()) > 0 ? await page.locator("button[data-setup]").first().getAttribute("data-setup") : "none"}`);
  }

  const composer = page.locator("textarea").first();
  await mic.first().click();
  await mic.first().and(page.locator('[data-phase="listening"]')).waitFor({ timeout: 60_000 }).catch(() => log("never reached listening"));
  await shot(page, "listening");
  // the fake device loops the file with no silence, so the phrase is cut when recording stops: record the whole clip (11 s), then stop
  await page.waitForTimeout(scenario === Scenario.Success ? 12_000 : 4_000);
  const toastsNow = await page.locator("[data-sonner-toast]").allInnerTexts();
  if ((await mic.first().getAttribute("data-phase")) === "listening") {
    await mic.first().click();
    await shot(page, "stopping");
  }
  log("waiting for the transcript or a toast (the engine loads on the first phrase, about 4 s for Parakeet)");
  const deadline = Date.now() + 120_000;
  let text = "";
  let toasts: string[] = toastsNow;
  while (Date.now() < deadline) {
    text = await composer.inputValue().catch(() => "");
    toasts = await page.locator("[data-sonner-toast]").allInnerTexts();
    if (plain(text).includes(expectWords) || toasts.length > 0) break;
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(500);
  await shot(page, scenario === Scenario.Success ? "transcript" : "failure-toast");
  log(`composer: ${JSON.stringify(text)}`);
  log(`toasts: ${toasts.join(" | ") || "none"}`);
  if (scenario === Scenario.Success) {
    check("transcript landed in the composer", plain(text).includes(expectWords), text);
    check("no failure toast", toasts.length === 0, toasts.join(" | "));
  } else {
    check("no transcript was inserted", text === "");
    check("the toast names the cause and the log", toasts.some((line) => line.includes(failureCause) && line.includes("speech/host.log")), toasts.join(" | "));
  }
  // Settings > Voice: Parakeet TDT v3 is the default and can be picked (another model is picked and the default is chosen back)
  await page.getByRole("link", { name: "Settings" }).or(page.getByRole("button", { name: "Settings" })).first().click({ timeout: 15_000 });
  await shot(page, "settings-opened");
  await page.getByText("Voice", { exact: true }).first().click({ timeout: 15_000 });
  const picker = page.locator("select#voice-model");
  await picker.waitFor({ state: "visible", timeout: 15_000 }).catch(() => undefined);
  const labels = await picker.locator("option").allInnerTexts().catch(() => [] as string[]);
  const selected = await picker.evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.textContent ?? "").catch(() => "");
  await shot(page, "settings-voice");
  check("Settings > Voice lists Parakeet TDT v3", labels.some((label) => label.includes("Parakeet TDT v3")), labels.join(" | "));
  check("Parakeet TDT v3 is the selected default", selected.includes("Parakeet TDT v3"), selected);
  const other = labels.find((label) => !label.includes("Parakeet TDT v3") && !label.includes("Unavailable"));
  if (other !== undefined) {
    await picker.selectOption({ label: other });
    await picker.selectOption({ label: labels.find((label) => label.includes("Parakeet TDT v3"))! });
    const back = await picker.evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.textContent ?? "");
    check("Parakeet TDT v3 can be selected again", back.includes("Parakeet TDT v3"), back);
  }
  log(`console errors: ${consoleLines.filter((l) => l.startsWith("error")).slice(0, 5).join(" || ") || "none"}`);
} finally {
  clearTimeout(timer);
  await browser.close().catch(() => undefined);
}
if (failures.length > 0) {
  console.error(`FAILED: ${failures.join(", ")}`);
  process.exit(1);
}
log("all checks passed");

import { isAbsolute, join } from "node:path";
import type { Page } from "playwright-core";

import { connectClient } from "./Client";
import type { AppClient } from "./Client";
import { assert, goTo, launch, newRun, runSpec } from "./Steps";
import { waitFor } from "./support/Index";

const SETTLE_MS = 8_000;
const MARKER = "21003";

const PRODUCT: Readonly<Record<string, string>> = { powershell: "7001*3", pwsh: "7001*3", cmd: "set /a 7001*3" };
const productOf = (kind: string): string => PRODUCT[kind] ?? "echo $((7001*3))";
const productFor = (kind: string, a: number): string => productOf(kind).replace("7001", String(a));
const SLEEP: Readonly<Record<string, string>> = { powershell: "ping -n 120 127.0.0.1 > nul", pwsh: "ping -n 120 127.0.0.1 > nul", cmd: "ping -n 120 127.0.0.1 > nul" };
const sleepOf = (kind: string): string => SLEEP[kind] ?? "sleep 120";
const SIZE: Readonly<Record<string, string>> = {
  powershell: 'Write-Output ("SZ{0}x{1}" -f $Host.UI.RawUI.WindowSize.Width, $Host.UI.RawUI.WindowSize.Height)',
  pwsh: 'Write-Output ("SZ{0}x{1}" -f $Host.UI.RawUI.WindowSize.Width, $Host.UI.RawUI.WindowSize.Height)',
  cmd: "mode con",
};
const sizeOf = (kind: string): string => SIZE[kind] ?? "echo SZ$(stty size | tr ' ' x)";
function sizeIn(kind: string, text: string): { cols: number; rows: number } | null {
  if (kind === "cmd") {
    const rows = [...text.matchAll(/Lines:\s+(\d+)/g)].pop()?.[1];
    const cols = [...text.matchAll(/Columns:\s+(\d+)/g)].pop()?.[1];
    return rows === undefined || cols === undefined ? null : { cols: Number(cols), rows: Number(rows) };
  }
  const found = [...text.matchAll(/SZ(\d+)x(\d+)/g)].pop();
  if (found === undefined) {
    return null;
  }
  const [first, second] = [Number(found[1]), Number(found[2])];
  return kind === "powershell" || kind === "pwsh" ? { cols: first, rows: second } : { cols: second, rows: first };
}

const panes = (page: Page) => page.locator("[data-pane-id]");
const terminal = (page: Page) => page.locator("[data-terminal-id]");
const screenText = async (page: Page): Promise<string> =>
  (await terminal(page).first().evaluate((frame) => (frame as unknown as { aghText?: () => string }).aghText?.() ?? "")) ?? "";
async function hostText(app: AppClient, id: string, ms = 1_500): Promise<string> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), ms);
  let text = "";
  try {
    for await (const event of app.client.terminals.attach({ id, restore: "tail" }, { signal: abort.signal })) {
      if (event.kind === "output") {
        text += Buffer.from(event.dataB64, "base64").toString("utf8");
      }
    }
  } catch {
  } finally {
    clearTimeout(timer);
  }
  return text;
}
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function palette(page: Page, command: string): Promise<void> {
  await page.keyboard.press("Control+K");
  await page.getByRole("dialog", { name: "Command palette" }).getByText(command, { exact: true }).click();
}

async function typeLine(page: Page, text: string): Promise<void> {
  await terminal(page).first().locator("[data-slot=terminal-screen]").click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

await runSpec("terminal", async (checks) => {
  const run = newRun("terminal");
  let desktop = await launch("terminal", run);
  let page = desktop.page;
  let app = await connectClient(page);
  const chat = (await app.client.sessions.create({ title: "Terminal chat" })).session.id;
  const shells = await app.client.terminals.shells();
  const kind = shells.items[0]?.kind ?? "sh";
  let terminalId = "";
  let pid = 0;

  await checks.check("a terminal opens from the palette beside the chat", async () => {
    await goTo(page, `#/sessions/${chat}`);
    await panes(page).first().waitFor({ state: "visible", timeout: 30_000 });
    await palette(page, "New terminal here");
    await terminal(page).first().waitFor({ state: "visible", timeout: 30_000 });
    terminalId = (await terminal(page).first().getAttribute("data-terminal-id")) ?? "";
    assert(terminalId !== "", "the pane has no terminal id");
    await waitFor(async () => (await terminal(page).first().getAttribute("data-terminal-phase")) === "live", 30_000, "the terminal is live");
  });
  await checks.check("the host started it for the chat, in an absolute folder, and a command prints its marker", async () => {
    const made = await app.client.terminals.get({ id: terminalId });
    assert.equal(made.sessionId, chat);
    assert(isAbsolute(made.cwd), `cwd is not absolute: ${made.cwd}`);
    assert(made.cwdSource !== "explicit", `cwd source: ${made.cwdSource}`);
    pid = made.pid ?? 0;
    await typeLine(page, productOf(kind));
    await waitFor(async () => (await hostText(app, terminalId)).includes(MARKER), 30_000, `the marker ${MARKER} in the host's buffer`);
    await waitFor(async () => (await screenText(page)).includes(MARKER), 30_000, `the marker ${MARKER} on the screen`);
  });
  await checks.check("Ctrl+C interrupts a running command and the prompt returns", async () => {
    await typeLine(page, sleepOf(kind));
    await page.waitForTimeout(1_500);
    await page.keyboard.press("Control+C");
    await page.waitForTimeout(2_500);
    await typeLine(page, productFor(kind, 7002));
    await waitFor(async () => (await hostText(app, terminalId)).includes("21006"), 20_000, "the output 21006 of a command typed after Ctrl+C (the host's buffer; the sleep would still hold the shell)");
  });
  await checks.check("arrow up recalls the last command and Enter runs it again", async () => {
    const count = async (): Promise<number> => (await hostText(app, terminalId)).split("21009").length - 1;
    await typeLine(page, productFor(kind, 7003));
    await waitFor(async () => (await count()) === 1, 20_000, "the first output 21009");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await waitFor(async () => (await count()) === 2, 20_000, `the second output 21009 from the recalled command (the host's buffer holds ${await count()})`);
  });
  await checks.check("a size set on the host reaches the shell, twice", async () => {
    for (const [cols, rows] of [[101, 31], [88, 24]] as const) {
      assert.deepEqual(await app.client.terminals.resize({ id: terminalId, cols, rows, intent: "claim" }), { cols, rows, owner: true });
      await typeLine(page, sizeOf(kind));
      await waitFor(async () => JSON.stringify(sizeIn(kind, await hostText(app, terminalId))) === JSON.stringify({ cols, rows }), 20_000, `the shell reporting ${cols}x${rows}; last read ${JSON.stringify(sizeIn(kind, await hostText(app, terminalId)))}`);
    }
  });
  await checks.check("a multi-line paste runs each line", async () => {
    await terminal(page).first().locator("[data-slot=terminal-screen]").click();
    const text = `${productFor(kind, 7004)}\n${productFor(kind, 7005)}\n`;
    await page.evaluate(`(() => {
      const area = document.querySelector("[data-terminal-id] textarea");
      const data = new DataTransfer();
      data.setData("text/plain", ${JSON.stringify(text)});
      area.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    })()`);
    await waitFor(async () => {
      const seen = await hostText(app, terminalId);
      return seen.includes("21012") && seen.includes("21015");
    }, 20_000, "both outputs of the pasted lines, 21012 and 21015");
  });
  await checks.check("a chat split beside the terminal leaves the terminal and its screen alone", async () => {
    await page.locator(`[data-pane-session="${chat}"]`).first().click();
    await palette(page, "Split right");
    await waitFor(async () => (await page.locator(`[data-pane-session="${chat}"]`).count()) === 2, 30_000, "two chat panes");
    assert.equal(await terminal(page).count(), 1);
    assert.equal(await terminal(page).first().getAttribute("data-terminal-phase"), "live");
    assert((await screenText(page)).includes(MARKER), "the screen was lost by the split");
  });
  await checks.check("exit shows the banner and keeps the last screen", async () => {
    await typeLine(page, "exit");
    await page.locator("[data-slot=terminal-ended]").waitFor({ state: "visible", timeout: 30_000 });
    assert((await screenText(page)).includes(MARKER), "the last screen was not kept");
  });
  await checks.check("after a restart on the same data the pane says the process ended, and Respawn gives a prompt again", async () => {
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    const profile = join(desktop.runDir, "webview");
    const workspaces = desktop.workspacesDir;
    await desktop.stop();
    desktop = await launch("terminal-again", run, { env: { WEBVIEW2_USER_DATA_FOLDER: profile, AGENT_HARNESS_WORKSPACES_DIR: workspaces } });
    page = desktop.page;
    app = await connectClient(page);
    await goTo(page, `#/sessions/${chat}`);
    await page.locator("[data-slot=terminal-ended]").waitFor({ state: "visible", timeout: 60_000 });
    await page.getByRole("button", { name: "Respawn" }).click();
    await waitFor(async () => (await terminal(page).first().getAttribute("data-terminal-phase")) === "live", 30_000, "the respawned terminal is live");
    terminalId = (await terminal(page).first().getAttribute("data-terminal-id")) ?? "";
    pid = (await app.client.terminals.get({ id: terminalId })).pid ?? 0;
    await typeLine(page, productOf(kind));
    await waitFor(async () => (await screenText(page)).includes(MARKER), 30_000, "the marker from the new shell");
  });
  await checks.check("closing the pane closes the terminal on the host and leaves no shell process", async () => {
    assert(pid > 0 && alive(pid), "the shell is not running before the close");
    await terminal(page).first().locator("[data-slot=terminal-screen]").click();
    await page.keyboard.press("Control+Alt+W");
    await waitFor(async () => (await app.client.terminals.list({})).items.length === 0, 30_000, "no terminal on the host");
    await waitFor(() => !alive(pid), 30_000, `the shell process ${pid} is gone`);
  });
  await checks.check("stopping the app leaves no shell process either", async () => {
    await palette(page, "New terminal");
    await terminal(page).first().waitFor({ state: "visible", timeout: 30_000 });
    terminalId = (await terminal(page).first().getAttribute("data-terminal-id")) ?? "";
    pid = (await app.client.terminals.get({ id: terminalId })).pid ?? 0;
    assert(pid > 0 && alive(pid), "the shell is not running");
    await desktop.stop();
    await waitFor(() => !alive(pid), 30_000, `the shell process ${pid} ended with the app`);
  });
});

import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TerminalCwdSource, TerminalIntent, TerminalStatus } from "@agent-harness/core";
import { BunPtyDriver, INTERRUPT_GRACE_MS } from "@agent-harness/host/terminals/BunPtyDriver";
import { TerminalRegistry } from "@agent-harness/host/terminals/Registry";
import type { TerminalStreamItem } from "@agent-harness/host/terminals/Registry";
import { detectShells } from "@agent-harness/host/terminals/Shells";

// ONE smoke test on a real pty: start the default shell, run a command whose typed echo differs from its output (the marker technique of the D4a spike:
// the prompt text is never relied on), read the output over `attach`, close the terminal, and check that no process is left.

const shells = detectShells();
const supported = typeof (Bun as { Terminal?: unknown }).Terminal === "function" && shells.length > 0;
const dir = mkdtempSync(join(tmpdir(), "pty-"));

afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A command that prints `marker` without the line typed containing it whole. */
function say(kind: string, marker: string): string {
  const [a, b] = [marker.slice(0, 3), marker.slice(3)];
  if (kind === "pwsh" || kind === "powershell") {
    return `Write-Output ('${a}'+'${b}')`;
  }
  return kind === "cmd" ? `echo ${a}^${b}` : `echo ${a}''${b}`;
}

test.skipIf(!supported)("a real shell: run a command, read its output, close, and no process is left", async () => {
  const registry = new TerminalRegistry({ driver: new BunPtyDriver() });
  const shell = shells[0]!;
  const marker = `MKR${Math.random().toString(36).slice(2, 8)}`;
  try {
    const terminal = registry.create({ ownerId: "ann", shell, cwd: dir, cwdSource: TerminalCwdSource.Default, cols: 100, rows: 30 });
    expect(terminal.pid).toBeGreaterThan(0);
    const live = registry.attach(terminal.id, {});
    const input = say(shell.kind, marker);
    // the shell may still be starting: the command is typed until its output shows (a shell that is not ready yet queues the typed line)
    registry.input(terminal.id, Buffer.from(`${input}\r`));
    let output = "";
    const until = Date.now() + 40_000;
    while (!output.includes(marker) && Date.now() < until) {
      const next = await Promise.race([live.next(), new Promise<"idle">((resolve) => setTimeout(() => resolve("idle"), 1000))]);
      if (next === "idle") {
        continue;
      }
      if (next.done === true) {
        break;
      }
      const event = (next.value as TerminalStreamItem).event as { kind?: string; dataB64?: string };
      output += event.kind === "output" ? Buffer.from(event.dataB64 ?? "", "base64").toString("utf8") : "";
    }
    expect(output).toContain(marker);
    expect(registry.get(terminal.id).status).toBe(TerminalStatus.Running);
    const pid = terminal.pid as number;
    await registry.close(terminal.id);
    // the tree was killed before the pty was closed
    const gone = Date.now() + 5000;
    while (alive(pid) && Date.now() < gone) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(alive(pid)).toBe(false);
    expect(registry.pids()).toEqual([]);
  } finally {
    await registry.disposeAll();
  }
}, 60_000);

// The keys and the size beyond the marker, on a real pty: Ctrl+C (byte 3) ends a running command and the shell takes the next line, arrow up recalls the last line, and a
// resize of the pty is what the shell reports. The live spec (tests/e2e/Terminal.webview2.ts) proves the same through the pane.

type Live = { readonly registry: TerminalRegistry; readonly id: string; readonly kind: string; readonly text: () => string; readonly send: (input: string) => void };

/** Read what the terminal prints in the background; `waitFor` checks the whole output so far. */
async function withShell(run: (live: Live) => Promise<void>): Promise<void> {
  const registry = new TerminalRegistry({ driver: new BunPtyDriver() });
  const shell = shells[0]!;
  try {
    const terminal = registry.create({ ownerId: "ann", shell, cwd: dir, cwdSource: TerminalCwdSource.Default, cols: 100, rows: 30 });
    const stream = registry.attach(terminal.id, {});
    let output = "";
    const reading = (async () => {
      for (;;) {
        const next = await stream.next();
        if (next.done === true) {
          return;
        }
        const event = (next.value as TerminalStreamItem).event as { kind?: string; dataB64?: string };
        output += event.kind === "output" ? Buffer.from(event.dataB64 ?? "", "base64").toString("utf8") : "";
      }
    })();
    await run({ registry, id: terminal.id, kind: shell.kind, text: () => output, send: (input) => registry.input(terminal.id, Buffer.from(input)) });
    void reading;
  } finally {
    await registry.disposeAll();
  }
}

async function until(what: string, condition: () => boolean, ms = 30_000): Promise<void> {
  const stop = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > stop) {
      throw new Error(`STALE: ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const POWERSHELL = (kind: string): boolean => kind === "pwsh" || kind === "powershell";
// A program the shell starts, not a cmdlet: on Windows the host ends what the shell runs (`interruptKillsChildren`); `Start-Sleep` runs inside PowerShell and a Ctrl+C does not end it (found here).
const SLEEP = (kind: string): string => (POWERSHELL(kind) || kind === "cmd" ? "ping -n 120 127.0.0.1 > nul" : "sleep 120");
const SIZE = (kind: string): string =>
  POWERSHELL(kind) ? 'Write-Output ("SZ{0}x{1}" -f $Host.UI.RawUI.WindowSize.Width, $Host.UI.RawUI.WindowSize.Height)' : kind === "cmd" ? "mode con" : "echo SZ$(stty size | tr ' ' x)";

function sizeShown(kind: string, text: string): { cols: number; rows: number } | null {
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
  return POWERSHELL(kind) ? { cols: first, rows: second } : { cols: second, rows: first };
}

test.skipIf(!supported)("Ctrl+C ends a running command and the shell takes the next line", async () => {
  await withShell(async ({ send, text, kind }) => {
    const marker = `MKR${Math.random().toString(36).slice(2, 8)}`;
    send(`${SLEEP(kind)}\r`);
    await new Promise((resolve) => setTimeout(resolve, 2_500)); // the shell is up and the command running: a later line cannot run until it ends
    send("\x03");
    await new Promise((resolve) => setTimeout(resolve, INTERRUPT_GRACE_MS + 1_500)); // a shell that ignored it has what it runs ended after the grace
    send(`${say(kind, marker)}\r`);
    await until(`the output ${marker} of a line typed after Ctrl+C`, () => text().includes(marker), 25_000);
  });
}, 60_000);

test.skipIf(!supported)("arrow up recalls the last line and Enter runs it again", async () => {
  await withShell(async ({ send, text, kind }) => {
    const marker = `MKR${Math.random().toString(36).slice(2, 8)}`;
    const count = (): number => text().split(marker).length - 1;
    send(`${say(kind, marker)}\r`);
    await until(`the first output ${marker}`, () => count() === 1);
    send("\x1b[A\r");
    await until(`the second output ${marker} from the recalled line (output holds ${count()})`, () => count() === 2, 15_000);
  });
}, 60_000);

test.skipIf(!supported)("a resize of the pty is the size the shell reports, twice", async () => {
  await withShell(async ({ registry, id, send, text, kind }) => {
    for (const [cols, rows] of [[101, 31], [88, 24]] as const) {
      expect(registry.resize(id, "ann", cols, rows, TerminalIntent.Claim)).toEqual({ cols, rows, owner: true });
      send(`${SIZE(kind)}\r`);
      await until(`the shell reporting ${cols}x${rows}; last read ${JSON.stringify(sizeShown(kind, text()))}`, () => {
        const seen = sizeShown(kind, text());
        return seen?.cols === cols && seen.rows === rows;
      }, 20_000);
    }
  });
}, 60_000);

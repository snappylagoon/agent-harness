/**
 * D4a ConPTY spike (docs/specs/DOCK_WORKSPACE_PLAN.md, phase D4a). A scoped script, not part of any
 * package and not shipped. It answers, on this machine, whether `Bun.spawn(cmd, {terminal})` is a usable
 * pty driver on Windows, interpreted and inside a `bun build --compile` binary.
 *
 * Run:
 *   bun scripts/spikes/PtySpike.ts [--shell powershell|cmd|gitbash|pwsh|all] [--cycles 50] [--json out.json]
 *   bun scripts/spikes/PtySpike.ts --mode ws [--shell gitbash]     flood over a local JSON WebSocket with a live feed (D4a.2)
 *   bun scripts/spikes/PtySpike.ts --mode lifetime                 what survives when the parent dies (D4a.4)
 * Compiled: bun build --compile scripts/spikes/PtySpike.ts --outfile <out>.exe, then run the exe with the same flags.
 *
 * Matrix per shell: echo, resize, ctrl-c, flood, unicode, kill tree (taskkill /T, terminal.close alone,
 * proc.kill alone), exit code, N open/close cycles with a leak check. Every step prints a line with the
 * elapsed seconds and has its own timeout that prints `STALE: <step>` and moves on (exit code 1 at the end).
 * Only processes the script started are ever killed; a finally block kills them all.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { release, tmpdir } from "node:os";
import { join } from "node:path";

type Status = "pass" | "fail" | "stale" | "skip" | "info";
interface Row { shell: string; test: string; status: Status; notes: string }
interface Proc { ProcessId: number; ParentProcessId: number; Name: string; CommandLine: string | null }
interface ShellDef { name: string; exe: string; args: string[]; kind: "ps" | "cmd" | "bash" }

const POWERSHELL = "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
const rows: Row[] = [];
const extra: Record<string, unknown> = {};
const t0 = performance.now();
const elapsed = (): string => ((performance.now() - t0) / 1000).toFixed(1).padStart(6);
const log = (message: string): void => console.log(`[${elapsed()}s] ${message}`);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const argv = process.argv.slice(2);
const opt = (name: string, fallback: string): string => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1]! : fallback;
};

function shellDefs(): Record<string, ShellDef | null> {
  const pwsh = Bun.which("pwsh") ?? (existsSync("C:/Program Files/PowerShell/7/pwsh.exe") ? "C:/Program Files/PowerShell/7/pwsh.exe" : null);
  const gitbash = "C:/Program Files/Git/bin/bash.exe";
  return {
    powershell: { name: "powershell", exe: POWERSHELL, args: ["-NoLogo"], kind: "ps" },
    cmd: { name: "cmd", exe: process.env.ComSpec ?? "C:/Windows/System32/cmd.exe", args: [], kind: "cmd" },
    gitbash: existsSync(gitbash) ? { name: "gitbash", exe: gitbash, args: ["-i"], kind: "bash" } : null,
    pwsh: pwsh ? { name: "pwsh", exe: pwsh, args: ["-NoLogo"], kind: "ps" } : null,
  };
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9]/g;
const live = new Set<Session>();

class Session {
  proc: ReturnType<typeof Bun.spawn>;
  clean = "";
  trimmed = 0;
  bytes = 0;
  chunks = 0;
  maxGapMs = 0;
  lastAt = 0;
  onBytes: ((chunk: Uint8Array) => void) | null = null;
  private decoder = new TextDecoder();

  constructor(readonly def: ShellDef, cols = 120, rows = 30) {
    this.proc = Bun.spawn([def.exe, ...def.args], {
      env: { ...process.env, TERM: "xterm-256color" },
      terminal: {
        cols,
        rows,
        data: (_terminal: unknown, chunk: Uint8Array): void => this.onData(chunk),
      },
    });
    live.add(this);
  }

  private onData(chunk: Uint8Array): void {
    const now = performance.now();
    if (this.lastAt) this.maxGapMs = Math.max(this.maxGapMs, now - this.lastAt);
    this.lastAt = now;
    this.bytes += chunk.length;
    this.chunks += 1;
    this.onBytes?.(chunk);
    this.clean += this.decoder.decode(chunk, { stream: true }).replace(ANSI, "");
    if (this.clean.length > 2_000_000) {
      this.trimmed += 1_000_000;
      this.clean = this.clean.slice(1_000_000);
    }
  }

  get pid(): number { return this.proc.pid; }
  get pos(): number { return this.trimmed + this.clean.length; }
  send(line: string): void { this.proc.terminal!.write(`${line}\r`); }

  /** Poll for text produced after `since`; returns the new text or null on timeout. */
  async waitFor(needle: string | RegExp, since: number, ms: number): Promise<string | null> {
    const end = performance.now() + ms;
    while (performance.now() < end) {
      const text = this.clean.slice(Math.max(0, since - this.trimmed));
      if (typeof needle === "string" ? text.includes(needle) : needle.test(text)) return text;
      if (this.proc.exitCode !== null) return null;
      await sleep(20);
    }
    return null;
  }

  /** A command that prints `text` without the typed echo containing it verbatim. */
  say(text: string): string {
    const a = text.slice(0, 2);
    const b = text.slice(2);
    if (this.def.kind === "ps") return `Write-Output ('${a}'+'${b}')`;
    if (this.def.kind === "cmd") return `echo ${a}^${b}`;
    return `echo ${a}''${b}`;
  }

  async ready(ms = 25_000): Promise<void> {
    const tag = `RD${Math.random().toString(36).slice(2, 8)}`;
    const since = this.pos;
    this.send(this.say(tag));
    if ((await this.waitFor(tag, since, ms)) === null) throw new Error("shell never became ready");
  }

  async disposeTree(): Promise<void> {
    live.delete(this);
    if (this.proc.exitCode === null) killTree(this.pid);
    try { this.proc.terminal?.close(); } catch { /* already closed */ }
    await Promise.race([this.proc.exited, sleep(3000)]);
  }
}

function killTree(pid: number): void {
  Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" });
}

async function snapshot(): Promise<Proc[]> {
  const p = Bun.spawn(
    [POWERSHELL, "-NoProfile", "-NonInteractive", "-Command",
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress"],
    { stdout: "pipe", stderr: "ignore" },
  );
  const text = await new Response(p.stdout as ReadableStream).text();
  await p.exited;
  const parsed = JSON.parse(text) as Proc[] | Proc;
  return Array.isArray(parsed) ? parsed : [parsed];
}

function descendants(snap: Proc[], root: number): Proc[] {
  const out: Proc[] = [];
  const queue = [root];
  while (queue.length) {
    const parent = queue.shift()!;
    for (const p of snap) if (p.ParentProcessId === parent && !out.includes(p)) { out.push(p); queue.push(p.ProcessId); }
  }
  return out;
}

const pingLen = Number(opt("ping-len", String(20000 + Math.floor(Math.random() * 9000))));
const pingCommand = (def: ShellDef): string =>
  def.kind === "ps" ? `ping -n 300 -l ${pingLen} 127.0.0.1 | Out-Null` : `ping -n 300 -l ${pingLen} 127.0.0.1 >${def.kind === "cmd" ? "nul" : "/dev/null"}`;
const isOurPing = (p: Proc): boolean => /^ping\.exe$/i.test(p.Name) && !!p.CommandLine?.includes(`-l ${pingLen} `);

function currentRows(snap: Proc[]): Map<number, Proc> { return new Map(snap.map((p) => [p.ProcessId, p])); }

// ---- step runner --------------------------------------------------------------------------------------------

async function step(shell: string, test: string, ms: number, fn: () => Promise<{ status?: Status; notes: string }>, onBad?: () => Promise<void>): Promise<void> {
  const start = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    fn().then(
      (r) => ({ status: r.status ?? ("pass" as Status), notes: r.notes }),
      (e: unknown) => ({ status: "fail" as Status, notes: e instanceof Error ? e.message : String(e) }),
    ),
    new Promise<{ status: Status; notes: string }>((resolve) => { timer = setTimeout(() => resolve({ status: "stale", notes: `no result in ${ms} ms` }), ms); }),
  ]);
  clearTimeout(timer);
  const secs = ((performance.now() - start) / 1000).toFixed(1);
  if (outcome.status === "stale") log(`STALE: ${shell}/${test}`);
  log(`${shell} / ${test}: ${outcome.status.toUpperCase()} (${secs}s) ${outcome.notes}`);
  rows.push({ shell, test, ...outcome });
  if ((outcome.status === "stale" || outcome.status === "fail") && onBad) await onBad();
}

// ---- matrix -------------------------------------------------------------------------------------------------

async function runShell(def: ShellDef, cycles: number): Promise<void> {
  const name = def.name;
  let s: Session | null = null;
  const get = async (): Promise<Session> => {
    if (!s || s.proc.exitCode !== null) { s = new Session(def); await s.ready(); }
    return s;
  };
  const drop = async (): Promise<void> => { if (s) await s.disposeTree(); s = null; };
  const tag = (): string => `MK${Math.random().toString(36).slice(2, 8)}`;

  await step(name, "echo", 40_000, async () => {
    const x = await get();
    const m = tag();
    const since = x.pos;
    const t = performance.now();
    x.send(x.say(m));
    if ((await x.waitFor(m, since, 8000)) === null) throw new Error("marker not echoed");
    return { notes: `round trip ${(performance.now() - t).toFixed(0)} ms` };
  }, drop);

  await step(name, "resize", 20_000, async () => {
    const x = await get();
    x.proc.terminal!.resize(90, 25);
    await sleep(400);
    const since = x.pos;
    if (def.kind === "ps") x.send("Write-Output ('SZ'+$Host.UI.RawUI.WindowSize.Width+'x'+$Host.UI.RawUI.WindowSize.Height)");
    else if (def.kind === "cmd") x.send("mode con");
    else x.send("stty size");
    const re = def.kind === "ps" ? /SZ90x25/ : def.kind === "cmd" ? /Columns:\s+90/ : /\b25 90\b/;
    const got = await x.waitFor(re, since, 8000);
    if (got === null) throw new Error(`size not seen: ${x.clean.slice(since - x.trimmed).replace(/\s+/g, " ").slice(0, 200)}`);
    const lines = def.kind === "cmd" ? /Lines:\s+(\d+)/.exec(got)?.[1] : undefined;
    return { notes: `120x30 -> 90x25 seen by the shell${lines ? ` (mode con Lines ${lines})` : ""}` };
  }, drop);

  const interrupt = (label: string, bytes: string): Promise<void> => step(name, label, 40_000, async () => {
    const x = await get();
    x.send(def.kind === "ps" ? "Start-Sleep 30" : def.kind === "cmd" ? "ping -n 30 127.0.0.1" : "sleep 30");
    await sleep(1500);
    const m = tag();
    const t = performance.now();
    const since = x.pos;
    x.proc.terminal!.write(bytes);
    await sleep(300);
    x.send(x.say(m));
    if ((await x.waitFor(m, since, 8000)) === null) throw new Error("the 30 s sleep was not interrupted (no prompt within 8 s)");
    if (x.proc.exitCode !== null) throw new Error("shell died");
    return { notes: `shell survived, prompt back in ${((performance.now() - t) / 1000).toFixed(1)}s (sleep was 30s)` };
  }, drop);
  await interrupt("ctrl-c", "\x03");
  // Ctrl+Break as a win32-input-mode key record (VK_CANCEL with left ctrl): the fallback when 0x03 is ignored.
  await interrupt("ctrl-break", "\x1b[3;70;0;1;8;1_\x1b[3;70;0;0;8;1_");

  // Fallback when no interrupt byte works: kill the shell's children (not the shell) and see the shell survive.
  await step(name, "interrupt-by-kill-children", 40_000, async () => {
    const x = await get();
    x.send(pingCommand(def));
    await sleep(2000);
    const kids = descendants(await snapshot(), x.pid).filter((p) => p.ParentProcessId === x.pid);
    if (!kids.length) throw new Error("no child of the shell found");
    for (const k of kids) killTree(k.ProcessId);
    const m = tag();
    const since = x.pos;
    x.send(x.say(m));
    if ((await x.waitFor(m, since, 8000)) === null) throw new Error("no prompt after killing the children");
    return { notes: `killed ${kids.map((k) => k.Name).join(",")}; shell survived and answered` };
  }, drop);

  await step(name, "flood", 150_000, async () => {
    const x = await get();
    let cmd: string;
    if (def.kind === "ps") cmd = `1..200000 | ForEach-Object { "line $_ abcdefghijklmnopqrstuvwxyz0123456789" }; ${x.say("FLEND")}`;
    else if (def.kind === "cmd") {
      const dir = join(tmpdir(), "ptyspike");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, "flood.txt");
      writeFileSync(file, Array.from({ length: 200_000 }, (_, i) => `line ${i} abcdefghijklmnopqrstuvwxyz0123456789`).join("\r\n") + "\r\n");
      cmd = `type "${file.replaceAll("/", "\\")}" & ${x.say("FLEND")}`;
    } else cmd = `yes abcdefghijklmnopqrstuvwxyz0123456789 | head -n 500000; ${x.say("FLEND")}`;
    let lagMax = 0;
    let last = performance.now();
    const lag = setInterval(() => { const n = performance.now(); lagMax = Math.max(lagMax, n - last - 10); last = n; }, 10);
    const b0 = x.bytes;
    const c0 = x.chunks;
    x.maxGapMs = 0;
    const since = x.pos;
    const t = performance.now();
    x.send(cmd);
    const done = await x.waitFor("FLEND", since, 140_000);
    clearInterval(lag);
    if (done === null) throw new Error("end marker never arrived");
    const secs = (performance.now() - t) / 1000;
    const mb = (x.bytes - b0) / 1e6;
    return { notes: `${mb.toFixed(1)} MB in ${secs.toFixed(1)}s = ${(mb / secs).toFixed(2)} MB/s, ${x.chunks - c0} chunks (avg ${Math.round((x.bytes - b0) / Math.max(1, x.chunks - c0))} B), max gap between callbacks ${x.maxGapMs.toFixed(0)} ms, max event-loop lag ${lagMax.toFixed(0)} ms` };
  }, drop);

  await step(name, "unicode", 30_000, async () => {
    const x = await get();
    if (def.kind === "cmd") { x.send("chcp 65001>nul"); await sleep(300); }
    const body = "x \u00e1\u00e9\u00ed\u00f5\u00e7 \u65e5\u672c\u8a9e \ud83d\ude00";
    const since = x.pos;
    x.send(x.say(`UC${body}`));
    const got = await x.waitFor(`UC${body}`, since, 8000);
    if (got === null) {
      const seen = x.clean.slice(since - x.trimmed).replace(/\s+/g, " ").slice(0, 200);
      throw new Error(`payload did not round trip: ${JSON.stringify(seen)}`);
    }
    return { notes: `accents, CJK and emoji round trip${def.kind === "cmd" ? " (after chcp 65001)" : ""}` };
  }, drop);
  await drop();

  for (const mode of ["taskkill", "close", "kill"] as const) {
    await step(name, `kill-${mode}`, 60_000, async () => {
      const x = new Session(def);
      try {
        await x.ready();
        x.send(pingCommand(def));
        await sleep(2000);
        const before = await snapshot();
        const tree = descendants(before, x.pid);
        const grand = tree.filter(isOurPing);
        if (!grand.length) throw new Error(`grandchild ping not found under shell ${x.pid}: ${tree.map((p) => p.Name).join(",")}`);
        if (mode === "taskkill") killTree(x.pid);
        else if (mode === "close") x.proc.terminal!.close();
        else x.proc.kill();
        await Promise.race([x.proc.exited, sleep(4000)]);
        await sleep(1500);
        const after = currentRows(await snapshot());
        const alive = [{ pid: x.pid, name: def.exe.split("/").pop()!.toLowerCase() }, ...tree.map((p) => ({ pid: p.ProcessId, name: p.Name.toLowerCase() }))]
          .filter((p) => after.get(p.pid)?.Name.toLowerCase() === p.name);
        const shellAlive = alive.some((p) => p.pid === x.pid);
        const grandAlive = grand.some((p) => after.get(p.ProcessId)?.Name.toLowerCase() === "ping.exe");
        for (const p of alive) Bun.spawnSync(["taskkill", "/PID", String(p.pid), "/F"], { stdout: "ignore", stderr: "ignore" });
        const notes = `tree=[${tree.map((p) => p.Name).join(",")}] shell alive after: ${shellAlive}, grandchild alive after: ${grandAlive}, proc.exited seen: ${x.proc.exitCode !== null}`;
        if (mode === "taskkill") {
          if (alive.length) throw new Error(`survivors after taskkill /T /F: ${notes}`);
          return { notes: `nothing left. ${notes}` };
        }
        return { status: "info", notes };
      } finally {
        await x.disposeTree();
      }
    });
  }

  await step(name, "exit-code", 30_000, async () => {
    const x = new Session(def);
    try {
      await x.ready();
      x.send("exit 7");
      const code = await Promise.race([x.proc.exited, sleep(8000).then(() => -1)]);
      if (code !== 7) throw new Error(`exit code ${code}`);
      return { notes: "proc.exited resolved with 7" };
    } finally { await x.disposeTree(); }
  });

  await step(name, `cycles-${cycles}`, cycles * 12_000 + 60_000, async () => {
    const before = await snapshot();
    const images = new Set([def.exe.split("/").pop()!.toLowerCase(), "ping.exe", "conhost.exe", "openconsole.exe"]);
    const count = (snap: Proc[]): Record<string, number> => {
      const c: Record<string, number> = {};
      for (const p of snap) if (images.has(p.Name.toLowerCase())) c[p.Name.toLowerCase()] = (c[p.Name.toLowerCase()] ?? 0) + 1;
      return c;
    };
    const pids: number[] = [];
    let failures = 0;
    const t = performance.now();
    for (let i = 1; i <= cycles; i++) {
      const x = new Session(def);
      pids.push(x.pid);
      try {
        await x.ready(20_000);
        x.send(pingCommand(def));
        await sleep(400);
      } catch (e) { failures++; log(`${name} cycle ${i} failed: ${(e as Error).message}`); }
      killTree(x.pid);
      try { x.proc.terminal!.close(); } catch { /* closed */ }
      await Promise.race([x.proc.exited, sleep(5000)]);
      live.delete(x);
      if (i % 10 === 0) log(`${name} cycles: ${i}/${cycles} done, ${failures} failed`);
      if (failures >= 3) throw new Error("3 failed cycles, aborting");
    }
    await sleep(1500);
    const after = await snapshot();
    const now = currentRows(after);
    const shellImage = def.exe.split("/").pop()!.toLowerCase();
    const leakedShells = pids.filter((p) => now.get(p)?.Name.toLowerCase() === shellImage);
    const leakedPings = after.filter(isOurPing);
    for (const p of [...leakedShells, ...leakedPings.map((q) => q.ProcessId)]) Bun.spawnSync(["taskkill", "/PID", String(p), "/F"], { stdout: "ignore", stderr: "ignore" });
    const notes = `${cycles} cycles in ${((performance.now() - t) / 1000).toFixed(0)}s, failed ${failures}; leaked shells ${leakedShells.length}, leaked grandchild pings ${leakedPings.length}; image counts before ${JSON.stringify(count(before))} after ${JSON.stringify(count(after))} (machine-wide, other programs add noise)`;
    if (failures || leakedShells.length || leakedPings.length) throw new Error(notes);
    return { notes };
  });
}

// ---- D4a.2: flood over a local JSON WebSocket with base64, ack window and a live feed -------------------------

const percentile = (values: number[], q: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! : 0;
};

async function wsMode(def: ShellDef): Promise<void> {
  const WINDOW = 256 * 1024;
  const FRAME = 48 * 1024;
  await step(def.name, `ws-throughput-${opt("source", "pty")}`, 200_000, async () => {
    const x = new Session(def);
    try {
      await x.ready();
      let pending: Uint8Array[] = [];
      let pendingBytes = 0;
      let unacked = 0;
      let maxBacklog = 0;
      let frames = 0;
      let sent = 0;
      x.onBytes = (chunk) => { pending.push(chunk.slice()); pendingBytes += chunk.length; maxBacklog = Math.max(maxBacklog, pendingBytes); };
      const feedDelays: { phase: string; delay: number }[] = [];
      let phase = "idle";
      let received = 0;
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch(req, srv) { if (srv.upgrade(req)) return undefined; return new Response("no"); },
        websocket: {
          open(ws) {
            const coalesce = setInterval(() => {
              while (pendingBytes > 0 && unacked < WINDOW) {
                const all = Buffer.concat(pending);
                const take = all.subarray(0, FRAME);
                const rest = all.subarray(take.length);
                pending = rest.length ? [rest] : [];
                pendingBytes = rest.length;
                unacked += take.length;
                sent += take.length;
                frames += 1;
                ws.send(JSON.stringify({ t: "out", d: take.toString("base64") }));
              }
            }, 16);
            let k = 0;
            const start = performance.now();
            const feed = (): void => {
              k += 1;
              const due = start + k * 100;
              ws.send(JSON.stringify({ t: "feed", due }));
              setTimeout(feed, Math.max(0, start + (k + 1) * 100 - performance.now()));
            };
            setTimeout(feed, 100);
            (ws as unknown as { stop: () => void }).stop = () => clearInterval(coalesce);
          },
          message(_ws, message) { const m = JSON.parse(String(message)) as { n: number }; unacked -= m.n; },
        },
      });
      const client = new WebSocket(`ws://127.0.0.1:${server.port}`);
      await new Promise<void>((resolve, reject) => { client.onopen = () => resolve(); client.onerror = () => reject(new Error("ws error")); });
      client.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data)) as { t: string; d?: string; due?: number };
        if (m.t === "out") {
          const n = Buffer.from(m.d!, "base64").length;
          received += n;
          client.send(JSON.stringify({ t: "ack", n }));
        } else feedDelays.push({ phase, delay: performance.now() - m.due! });
      };
      await sleep(4000);
      phase = "flood";
      const cmd = def.kind === "ps" ? `1..200000 | ForEach-Object { "line $_ abcdefghijklmnopqrstuvwxyz0123456789" }; ${x.say("FLEND")}`
        : def.kind === "cmd" ? `type "${join(tmpdir(), "ptyspike", "flood.txt").replaceAll("/", "\\")}" & ${x.say("FLEND")}`
        : `yes abcdefghijklmnopqrstuvwxyz0123456789 | head -n 500000; ${x.say("FLEND")}`;
      if (def.kind === "cmd") {
        mkdirSync(join(tmpdir(), "ptyspike"), { recursive: true });
        writeFileSync(join(tmpdir(), "ptyspike", "flood.txt"), Array.from({ length: 200_000 }, (_, i) => `line ${i} abcdefghijklmnopqrstuvwxyz0123456789`).join("\r\n") + "\r\n");
      }
      const synthetic = opt("source", "pty") === "synthetic";
      const b0 = x.bytes;
      const since = x.pos;
      const t = performance.now();
      let synthBytes = 0;
      if (synthetic) {
        // a source faster than any shell: 16 KB chunks for 8 s, paused while 8 MB wait to be sent (what a pty pause would do)
        const chunk = new Uint8Array(16 * 1024).fill(97);
        while (performance.now() - t < 8000) {
          if (pendingBytes > 8 * 1024 * 1024) { await sleep(1); continue; }
          pending.push(chunk);
          pendingBytes += chunk.length;
          maxBacklog = Math.max(maxBacklog, pendingBytes);
          synthBytes += chunk.length;
          if (synthBytes % (1024 * 1024) === 0) await new Promise<void>((r) => setImmediate(r));
        }
      } else {
        x.send(cmd);
        if ((await x.waitFor("FLEND", since, 150_000)) === null) throw new Error("end marker never arrived");
      }
      const produced = (performance.now() - t) / 1000;
      const total = synthetic ? synthBytes : x.bytes - b0;
      const drainStart = performance.now();
      while (received < sent + 0 || pendingBytes > 0 || unacked > 0) {
        if (performance.now() - drainStart > 60_000) throw new Error("client never drained");
        await sleep(20);
      }
      const secs = (performance.now() - t) / 1000;
      phase = "after";
      client.close();
      server.stop(true);
      const stat = (p: string): string => {
        const d = feedDelays.filter((f) => f.phase === p).map((f) => f.delay);
        return `${p}: n=${d.length} p50 ${percentile(d, 0.5).toFixed(1)} p95 ${percentile(d, 0.95).toFixed(1)} max ${Math.max(0, ...d).toFixed(1)} ms`;
      };
      extra.ws = { bytes: total, produceSeconds: produced, deliverSeconds: secs, frames, maxBacklogBytes: maxBacklog };
      return { notes: `${(total / 1e6).toFixed(1)} MB produced in ${produced.toFixed(1)}s, delivered to the client in ${secs.toFixed(1)}s = ${(total / 1e6 / secs).toFixed(2)} MB/s, ${frames} frames (window ${WINDOW / 1024} KB, frame ${FRAME / 1024} KB, 16 ms coalescing), max backlog ${(maxBacklog / 1e6).toFixed(2)} MB; feed delay (100 ms pings) ${stat("idle")}; ${stat("flood")}` };
    } finally { await x.disposeTree(); }
  });
}

// ---- D4a.4: what survives when the parent dies --------------------------------------------------------------------

function selfCommand(): string[] {
  const compiled = import.meta.path.includes("~BUN") || import.meta.path.includes("$bunfs");
  return compiled ? [process.execPath] : [process.execPath, import.meta.path];
}

async function lifetimeParent(def: ShellDef): Promise<void> {
  const s = new Session(def);
  await s.ready();
  s.send(pingCommand(def));
  await sleep(1200);
  console.log(`READY ${JSON.stringify({ shell: s.pid })}`);
  for await (const _chunk of Bun.stdin.stream()) { /* drain until the pipe closes */ }
  if (opt("on-close", "exit") === "killtree") killTree(s.pid);
  process.exit(0);
}

async function lifetimeMode(def: ShellDef): Promise<void> {
  const scenarios: { name: string; act: (parent: ReturnType<typeof Bun.spawn>) => Promise<void>; onClose: string }[] = [
    { name: "parent hard-killed (taskkill /F, no /T)", onClose: "exit", act: async (p) => { Bun.spawnSync(["taskkill", "/PID", String(p.pid), "/F"], { stdout: "ignore", stderr: "ignore" }); } },
    { name: "parent stdin closed, parent exits without killing children (today's sidecar shape)", onClose: "exit", act: async (p) => { (p.stdin as { end: () => void }).end(); } },
    { name: "parent stdin closed, parent kills the tree first (mitigation)", onClose: "killtree", act: async (p) => { (p.stdin as { end: () => void }).end(); } },
  ];
  for (const sc of scenarios) {
    await step(def.name, `lifetime: ${sc.name}`, 60_000, async () => {
      const parent = Bun.spawn([...selfCommand(), "--mode", "lifetime-parent", "--shell", def.name, "--on-close", sc.onClose, "--ping-len", String(pingLen)], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
      let shellPid = 0;
      try {
        let text = "";
        void (async () => { for await (const chunk of parent.stdout as ReadableStream<Uint8Array>) text += new TextDecoder().decode(chunk); })();
        const end = performance.now() + 30_000;
        while (!/READY \{.*\}/.test(text) && performance.now() < end) await sleep(50);
        const found = /READY (\{.*\})/.exec(text);
        if (!found) throw new Error(`parent never reported ready: ${text}`);
        shellPid = (JSON.parse(found[1]!) as { shell: number }).shell;
        const before = await snapshot();
        const tree = descendants(before, shellPid);
        const grand = tree.filter(isOurPing);
        if (!grand.length) throw new Error("grandchild ping not running before the act");
        await sc.act(parent);
        await Promise.race([parent.exited, sleep(8000)]);
        await sleep(2500);
        const after = currentRows(await snapshot());
        const parentAlive = after.has(parent.pid);
        const shellAlive = after.get(shellPid)?.Name.toLowerCase() === def.exe.split("/").pop()!.toLowerCase();
        const grandAlive = grand.some((g) => after.get(g.ProcessId)?.Name.toLowerCase() === "ping.exe");
        for (const g of grand) if (after.get(g.ProcessId)?.Name.toLowerCase() === "ping.exe") killTree(g.ProcessId);
        if (shellAlive) killTree(shellPid);
        return { status: "info", notes: `parent alive after: ${parentAlive}, pty shell alive after: ${shellAlive}, grandchild ping alive after: ${grandAlive}` };
      } finally {
        if (parent.exitCode === null) killTree(parent.pid);
        if (shellPid) killTree(shellPid);
      }
    });
  }
}

// ---- main ---------------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const mode = opt("mode", "matrix");
  const defs = shellDefs();
  const build = Bun.spawnSync(["cmd", "/c", "ver"]).stdout.toString().trim();
  const compiled = import.meta.path.includes("~BUN") || import.meta.path.includes("$bunfs");
  log(`bun ${Bun.version}, os release ${release()}, ${build}, ${compiled ? "COMPILED binary" : "interpreted"}, mode ${mode}`);
  if (mode === "lifetime-parent") { await lifetimeParent(defs[opt("shell", "cmd")]!); return; }
  const wanted = opt("shell", mode === "matrix" ? "all" : "gitbash");
  const names = wanted === "all" ? Object.keys(defs) : [wanted];
  for (const name of names) {
    const def = defs[name];
    if (!def) {
      log(`${name}: not installed here, skipped (not faked)`);
      rows.push({ shell: name, test: "all", status: "skip", notes: "not installed on this machine" });
      continue;
    }
    log(`--- ${name}: ${def.exe}`);
    if (mode === "ws") await wsMode(def);
    else if (mode === "lifetime") await lifetimeMode(def);
    else await runShell(def, Number(opt("cycles", "50")));
    const out = opt("json", "");
    if (out) writeFileSync(out, JSON.stringify({ bun: Bun.version, build, compiled, rows, extra }, null, 2));
  }
}

let exitCode = 0;
try {
  await main();
} finally {
  for (const s of [...live]) await s.disposeTree();
  const bad = rows.filter((r) => r.status === "fail" || r.status === "stale");
  console.log("\nSUMMARY");
  for (const r of rows) console.log(`${r.status.toUpperCase().padEnd(5)} ${r.shell} / ${r.test}: ${r.notes}`);
  if (rows.some((r) => r.status === "stale")) console.log(`STALE steps: ${rows.filter((r) => r.status === "stale").map((r) => `${r.shell}/${r.test}`).join(", ")}`);
  exitCode = bad.length ? 1 : 0;
}
process.exit(exitCode);

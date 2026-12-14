import { spawn } from "node:child_process";
import { assertSwapDirectory } from "./selfedit/SwapFiles";

/**
 * `bun scripts/SelfEditSwap.ts --new=<binary> --sha=<sha> --data-dir=<dir> --journal=<file> --old-url=<url> --old-token=<token> --old-program=<path> [--db=<file>] [--triple=<t>] [--recover]`
 * runs the supervisor swap (docs/SELF_EDIT.md, "Swap and rollback (handover protocol)") with the REAL ports: Bun.spawn, fetch, the file system and git.
 * Thin on purpose: the logic is `scripts/selfedit/Swap.ts`, tested with fakes. Not run against a real app in this change (pending gate).
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { recoverSwap, swap } from "./selfedit/Swap";
import type { Endpoint, ProcHandle, SwapOptions, SwapPorts } from "./selfedit/Swap";

export type SwapArgs = {
  newBinary: string;
  sha: string;
  dataDir: string;
  journal: string;
  oldUrl: string;
  oldToken: string;
  oldProgram: string;
  db: string;
  triple: string;
  recover: boolean;
};

export function parseSwapArgs(argv: readonly string[]): { ok: true; args: SwapArgs } | { ok: false; error: string } {
  const args: SwapArgs = { newBinary: "", sha: "", dataDir: "", journal: "", oldUrl: "", oldToken: "", oldProgram: "", db: "", triple: "", recover: false };
  for (const raw of argv) {
    if (raw === "--recover") {
      args.recover = true;
      continue;
    }
    const at = raw.indexOf("=");
    const name = at < 0 ? raw : raw.slice(0, at);
    const value = at < 0 ? "" : raw.slice(at + 1);
    if (value === "") return { ok: false, error: `unknown or empty argument ${raw}` };
    if (name === "--new") args.newBinary = value;
    else if (name === "--sha") args.sha = value;
    else if (name === "--data-dir") args.dataDir = value;
    else if (name === "--journal") args.journal = value;
    else if (name === "--old-url") args.oldUrl = value;
    else if (name === "--old-token") args.oldToken = value;
    else if (name === "--old-program") args.oldProgram = value;
    else if (name === "--db") args.db = value;
    else if (name === "--triple") args.triple = value;
    else return { ok: false, error: `unknown argument ${raw}` };
  }
  if (args.dataDir === "" || args.journal === "") return { ok: false, error: "--data-dir=<dir> and --journal=<file> are required" };
  if (!args.recover && (args.newBinary === "" || args.sha === "" || args.oldUrl === "" || args.oldToken === "" || args.oldProgram === "")) {
    return { ok: false, error: "--new, --sha, --old-url, --old-token and --old-program are required" };
  }
  if (args.db === "") args.db = `${args.dataDir.replace(/[\\/]+$/, "")}/agent-harness.db`;
  return { ok: true, args };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function handleOf(child: ReturnType<typeof Bun.spawn>): ProcHandle {
  let url: Promise<string | null> | null = null;
  return {
    pid: child.pid,
    stdinClose: () => void (child.stdin as { end?: () => void } | undefined)?.end?.(),
    exited: child.exited,
    kill: () => child.kill(),
    listening: (timeoutMs) => {
      url ??= (async () => {
        const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const next = await Promise.race([reader.read(), sleep(Math.max(0, deadline - Date.now())).then(() => null)]);
          if (next === null || next.done) return null;
          buffer += decoder.decode(next.value);
          for (const line of buffer.split(/\r?\n/)) {
            try {
              const parsed = JSON.parse(line) as { event?: string; url?: string };
              if (parsed.event === "listening" && parsed.url) return parsed.url;
            } catch {
              // not JSON
            }
          }
        }
        return null;
      })();
      return url;
    },
  };
}

async function call(endpoint: Endpoint, method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`${endpoint.url}${path}`, {
    method,
    headers: { authorization: `Bearer ${endpoint.token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const envelope = (await response.json()) as { ok?: boolean; data?: Record<string, unknown>; error?: unknown };
  if (!response.ok || envelope.ok === false) throw new Error(`${path}: ${response.status} ${JSON.stringify(envelope.error ?? "")}`);
  return envelope.data ?? {};
}

export function realPorts(dataDir: string, cwd: string = process.cwd()): SwapPorts {
  const git = (args: string[]): string => {
    const out = Bun.spawnSync(["git", ...args], { cwd });
    if (out.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr.toString()}`);
    return out.stdout.toString().trim();
  };
  return {
    process: {
      spawn: (program, args, env) => handleOf(Bun.spawn([program, ...args], { env: { ...process.env, ...env }, stdin: "pipe", stdout: "pipe", stderr: "inherit" })),
      run: async (program, args, env) => {
        const child = Bun.spawn([program, ...args], { env: { ...process.env, ...env }, stdout: "pipe", stderr: "inherit" });
        const stdout = await new Response(child.stdout).text();
        return { exitCode: await child.exited, stdout };
      },
    },
    clock: { now: () => Date.now(), sleep },
    fs: {
      copy: (from, to) => {
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(from, to);
      },
      exists: (path) => existsSync(path),
      readText: (path) => (existsSync(path) ? readFileSync(path, "utf8") : null),
      writeText: (path, text) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
      },
      remove: (path) => rmSync(path, { force: true }),
    },
    git: {
      tag: (name, sha) => void git(["tag", name, sha]),
      listTags: (prefix) => git(["tag", "--list", `${prefix}*`]).split("\n").filter(Boolean),
      currentSha: () => git(["rev-parse", "HEAD"]),
    },
    http: {
      healthz: async (endpoint) => {
        try {
          const response = await fetch(`${endpoint.url}/healthz`);
          const body = (await response.json()) as { status?: string; build_id?: string };
          return { status: body.status ?? "unreachable", build_id: body.build_id };
        } catch {
          return { status: "unreachable" };
        }
      },
      rpc: (endpoint, method, params) =>
        method === "meta.info" ? call(endpoint, "GET", "/api/v1/harness/meta") : call(endpoint, "POST", `/api/v1/harness/${method.replaceAll(".", "/")}`, params),
      drain: (endpoint, params) => call(endpoint, "POST", "/api/v1/harness/host/drain", params),
      shutdown: async (endpoint) => void (await call(endpoint, "POST", "/api/v1/harness/shutdown", {})),
    },
    notify: {
      notify: async (note) => {
        const line = `${new Date().toISOString()} ${note.level} ${note.title}: ${note.message}\n`;
        process.stderr.write(line);
        appendFileSync(`${dataDir}/self-edit-notices.log`, line);
      },
    },
    // UNVERIFIED: writes the pointer the app reads. The Rust emit of `sidecar-restart` is not written (docs/SELF_EDIT.md).
    publish: {
      publishEndpoint: async (endpoint, program) => {
        writeFileSync(`${dataDir}/sidecar-endpoint.json`, `${JSON.stringify({ url: endpoint.url, token: endpoint.token, program })}\n`);
      },
    },
    newToken: () => crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", ""),
  };
}

export async function main(argv: readonly string[]): Promise<number> {
  const parsed = parseSwapArgs(argv);
  if (!parsed.ok) {
    process.stderr.write(`${parsed.error}\n`);
    return 2;
  }
  const a = parsed.args;
  const ports = realPorts(a.dataDir);
  if (a.recover) {
    const result = await recoverSwap(a.journal, ports);
    console.log(JSON.stringify(result));
    return result.outcome === "failed" ? 1 : 0;
  }
  const opts: SwapOptions = {
    newBinary: a.newBinary,
    newSha: a.sha,
    triple: a.triple,
    dataDir: a.dataDir,
    journalPath: a.journal,
    dbPath: a.db,
    backupDir: `${a.dataDir.replace(/[\\/]+$/, "")}/swap-backup`,
    oldProgram: a.oldProgram,
    oldEndpoint: { url: a.oldUrl, token: a.oldToken },
    engineArgs: ["--data", a.dataDir],
  };
  const result = await swap(opts, ports);
  console.log(JSON.stringify(result));
  return result.outcome === "failed" ? 1 : 0;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}

export type SwapProcessOptions = { program: string; args: readonly string[]; workingDirectory: string; input?: string; env: Readonly<Record<string, string>>; signal: AbortSignal; timeoutMs: number };

export function runSwapProcess(options: SwapProcessOptions): Promise<{ exitCode: number; stdout: string }> {
  assertSwapDirectory(options.workingDirectory);
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 120_000 || options.signal.aborted) return Promise.reject(new Error("swap_process_refused"));
  return new Promise((resolveResult, reject) => {
    const child = spawn(options.program, [...options.args], { cwd: options.workingDirectory, env: { ...options.env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stdout = ""; let size = 0; let aborted = false; let stopTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (aborted) return;
      aborted = true;
      child.kill();
      stopTimer = setTimeout(() => reject(new Error("swap_process_exit_unknown")), 2000);
    };
    const timeout = setTimeout(stop, options.timeoutMs);
    options.signal.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", (data: Buffer) => { size += data.length; if (size > 64 * 1024) stop(); else stdout += data.toString("utf8"); });
    child.stderr.on("data", (data: Buffer) => { size += data.length; if (size > 64 * 1024) stop(); });
    child.stdin.on("error", stop);
    child.once("error", () => { cleanup(); reject(new Error("swap_process_unavailable")); });
    child.once("close", (code) => { cleanup(); if (aborted || code === null) reject(new Error("swap_process_stopped")); else resolveResult({ exitCode: code, stdout }); });
    function cleanup() { clearTimeout(timeout); clearTimeout(stopTimer); options.signal.removeEventListener("abort", stop); }
    child.stdin.end(options.input ?? "");
  });
}

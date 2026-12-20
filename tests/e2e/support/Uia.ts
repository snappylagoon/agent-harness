import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { killTree } from "./Process";

export const ROOT = resolve(import.meta.dir, "..", "..", "..");
export const AWS_PROFILE = "root-dev";
const started = Date.now();
export const log = (line: string): void => console.log(`[${Math.round((Date.now() - started) / 1000)}s] ${line}`);
export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export async function exec(command: string[], limitMs: number): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(command, { cwd: ROOT, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const timer = setTimeout(() => { console.error(`STALE: ${command.slice(0, 3).join(" ")}`); killTree(proc.pid); }, limitMs);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  return { code, out: out + err };
}

export const awsLoginValid = async (): Promise<boolean> => (await exec(["aws", "sts", "get-caller-identity", "--profile", AWS_PROFILE], 30_000)).code === 0;

export function person(pid: number): { drive(action: string, args?: Record<string, string>): Promise<void> } {
  return {
    async drive(action, args = {}) {
      const extra = Object.entries(args).flatMap(([key, value]) => [`-${key}`, value]);
      const result = await exec(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(ROOT, "scripts/browser-live/Drive.ps1"), "-AppPid", String(pid), "-Action", action, ...extra], 120_000);
      log(`person: ${action} -> ${result.out.trim().split("\n").at(-1)}`);
      if (result.code !== 0) throw new Error(`STALE: ${action}: ${result.out.trim()}`);
    },
  };
}

export function query<T = Record<string, unknown>>(data: string, sql: string, ...args: (string | number)[]): T[] {
  const db = new Database(join(data, "agent.db"), { readonly: true });
  try {
    return db.query(sql).all(...args) as T[];
  } finally {
    db.close();
  }
}

export async function startManaged(exe: string, plugins: string): Promise<{ pid: number; data: string }> {
  const data = join(tmpdir(), "agh-uia", `run-${Date.now()}`, "data");
  mkdirSync(join(data, "agents"), { recursive: true });
  const env: Record<string, string> = { ...(process.env as Record<string, string>), AGENT_HARNESS_DATA_DIR: data, AGENT_HARNESS_PLUGINS: plugins };
  for (const name of Object.keys(env)) if (name.startsWith("WEBVIEW2_")) delete env[name];
  const app = Bun.spawn([exe], { env, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  log(`managed desktop app started: pid ${app.pid}, data ${data}`);
  const begin = Date.now();
  try {
    while (!existsSync(join(data, "agent.db"))) {
      if (Date.now() - begin > 90_000) throw new Error("STALE: the engine did not create its database in 90 s");
      await sleep(1_000);
    }
  } catch (error) {
    killTree(app.pid);
    throw error;
  }
  return { pid: app.pid, data };
}

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BuiltinTool } from "@agent-harness/agent";
import type { Page } from "playwright-core";

import { axeSnapshot, cleanupAll, desktopExe, startDesktop, BUILD_HINT, DESKTOP_PLUGINS } from "./support/Index";
import type { Desktop } from "./support/Index";

export { assert };

const REPO = join(import.meta.dir, "..", "..");

export const MODEL_ENV = "AGH_E2E_MODEL";
export const HOST_MODEL_ENV = "AGENT_HARNESS_AGENT_MODEL";
export const SCRIPTED_PROVIDER = "fake";

export function liveModel(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const model = env[MODEL_ENV] ?? "";
  return /^[^:\s]+:\S+$/.test(model) && !model.startsWith(`${SCRIPTED_PROVIDER}:`) ? model : "";
}

export const hostModelEnv = (model: string): Record<string, string> => (model === "" ? {} : { [HOST_MODEL_ENV]: model });

type Separators = { readonly kind: string; readonly model?: { readonly from: string | null; readonly to: string | null } | null };

export function modelChanges(turns: readonly { readonly separators?: readonly Separators[] }[]): string[] {
  return turns.flatMap((turn) => (turn.separators ?? []).filter((one) => one.kind === "settings_changed" && one.model != null).map((one) => `${one.model?.from ?? "none"} to ${one.model?.to ?? "none"}`));
}

export type Run = { readonly root: string; readonly workspace: string; readonly dataDir: string; readonly seed: string };

export function newRun(scenario: string): Run {
  const root = mkdtempSync(join(tmpdir(), `agh-e2e-${scenario}-`));
  const run = { root, workspace: join(root, "ws"), dataDir: join(root, "data"), seed: join(root, "seed") };
  for (const dir of Object.values(run)) {
    mkdirSync(dir, { recursive: true });
  }
  return run;
}

export const AUTHOR_TOOLS: readonly string[] = [BuiltinTool.FileWrite, BuiltinTool.FileRead];

function agentsWithFileTools(dataDir: string, tools: readonly string[]): void {
  const from = join(REPO, "config", "agents");
  const to = join(dataDir, "agents");
  mkdirSync(to, { recursive: true });
  for (const file of readdirSync(from).filter((name) => name.endsWith(".agent.yaml"))) {
    const text = readFileSync(join(from, file), "utf8");
    writeFileSync(join(to, file), file.startsWith("builder.") ? text.replace(/enabled: \[bash,/, `enabled: [bash, ${tools.join(", ")},`) : text);
  }
}

function pluginsFor(run: Run, tools: readonly string[]): string {
  const parsed = Bun.YAML.parse(readFileSync(DESKTOP_PLUGINS, "utf8")) as { plugins: { id?: string; options?: Record<string, unknown> }[] };
  const builtin = parsed.plugins.find((row) => row.id === "builtin");
  assert(builtin !== undefined, "apps/agent-harness-api/resources/plugins.desktop.yaml has no builtin row");
  builtin.options = { ...(builtin.options ?? {}), tools: [BuiltinTool.Bash, ...tools] };
  const path = join(run.root, "plugins.yaml");
  writeFileSync(path, Bun.YAML.stringify(parsed, null, 2));
  return path;
}

export type Launch = { readonly env?: Record<string, string>; readonly folders?: readonly string[];  readonly fileTools?: readonly string[] };

export async function launch(scenario: string, run: Run, options: Launch = {}): Promise<Desktop> {
  const folders = [run.workspace, ...(options.folders ?? [])].map((path) => ({ path, access: "full" }));
  writeFileSync(join(run.dataDir, "workspace-folders.json"), JSON.stringify({ folders }, null, 2));
  const tools = options.fileTools ?? [BuiltinTool.FileWrite];
  agentsWithFileTools(run.dataDir, tools);
  const desktop = await startDesktop({ scenario, plugins: pluginsFor(run, tools), dataDir: run.dataDir, env: { ...hostModelEnv(liveModel()), ...options.env } });
  await desktop.page.getByRole("textbox", { name: "Message", exact: true }).first().waitFor({ state: "visible", timeout: 90_000 });
  return desktop;
}

export async function sessionIdOf(page: Page): Promise<string | null> {
  return (await page.evaluate<string>("location.hash")).match(/^#\/sessions\/([^/?#]+)/)?.[1] ?? null;
}

export async function goTo(page: Page, hash: string): Promise<void> {
  await page.evaluate(`location.hash = ${JSON.stringify(hash)}`);
}

export const ROUTE = { board: "#/board", settings: "#/settings" } as const;

export async function newChat(page: Page): Promise<void> {
  await page.getByRole("link", { name: "New chat", exact: true }).click();
  await page.getByRole("textbox", { name: "Message", exact: true }).first().waitFor({ state: "visible", timeout: 30_000 });
}

export async function setPermission(page: Page, label: string): Promise<void> {
  await page.locator('[data-slot="permission-selector"]').first().click();
  await page.getByRole("menuitemradio", { name: label }).click();
}

export async function chromeDigest(page: Page): Promise<{ violations: string[]; surfaces: string[]; links: string[] }> {
  const axe = await axeSnapshot(page);
  const found = await page.evaluate<{ surfaces: string[]; links: string[] }>(`({
    surfaces: [...document.querySelectorAll("[data-surface]")].map((one) => one.getAttribute("data-surface")),
    links: [...document.querySelectorAll("nav a, nav button")].map((one) => one.getAttribute("aria-label") ?? one.textContent?.trim() ?? ""),
  })`);
  return { violations: axe.violations.map((one) => one.replace(/:\d+$/, "")), ...found };
}

export class Checks {
  private n = 0;
  readonly failed: string[] = [];
  constructor(private readonly keepGoing: boolean = false) {}
  finish(): void {
    if (this.failed.length > 0) {
      throw new Error(`${this.failed.length} check(s) failed: ${this.failed.join("; ")}`);
    }
  }
  async check(name: string, body: () => Promise<void>): Promise<void> {
    const begin = Date.now();
    this.n++;
    try {
      await body();
    } catch (error) {
      console.error(`not ok ${this.n} ${name}: ${error instanceof Error ? error.message : String(error)}`);
      if (!this.keepGoing) {
        throw error;
      }
      this.failed.push(`${this.n} ${name}`);
      return;
    }
    console.log(`ok ${this.n} ${name} (${((Date.now() - begin) / 1000).toFixed(1)}s)`);
  }
}

export async function runSpec(name: string, body: (checks: Checks) => Promise<void>, options: { keepGoing?: boolean } = {}): Promise<never> {
  let code = 0;
  if (process.platform !== "win32" || desktopExe() === null) {
    console.log(`PENDING ${name}: ${process.platform !== "win32" ? "WebView2 runs on Windows only" : BUILD_HINT}`);
    process.exit(0);
  }
  try {
    const checks = new Checks(options.keepGoing === true);
    await body(checks);
    checks.finish();
    console.log(`done ${name}`);
  } catch (error) {
    console.error(`FAILED ${name}: ${error instanceof Error ? error.stack : String(error)}`);
    code = 1;
  } finally {
    cleanupAll();
  }
  process.exit(code);
}


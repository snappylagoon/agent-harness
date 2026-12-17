// The steps the WebView2 specs (tests/e2e/*.webview2.ts) share: the run's folders, the scripted launch, one chat turn with its approvals, the numbered
// checks and the few UI moves (new chat, route, permission mode). Everything that touches the app's own screens is here, so a changed label is one edit.
// Owned by the specs; tests/e2e/support is the harness and is not edited from here.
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

/** The environment variable that names the model of a live run: `<provider id>:<offering id>` of config/model_providers.yaml. */
export const MODEL_ENV = "AGH_E2E_MODEL";
/** The host variable the desktop shell hands to its sidecar as the model a session runs when it names none (the app's native/AgentModel.ts). */
export const HOST_MODEL_ENV = "AGENT_HARNESS_AGENT_MODEL";
/** The scripted model's provider: a live run never uses it. */
export const SCRIPTED_PROVIDER = "fake";

/** The live model of a run (`<provider>:<offering>`, never the scripted provider), or "" when the variable is not set to one. */
export function liveModel(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const model = env[MODEL_ENV] ?? "";
  return /^[^:\s]+:\S+$/.test(model) && !model.startsWith(`${SCRIPTED_PROVIDER}:`) ? model : "";
}

/** The environment that makes `model` the host's default: a new session, a delegate or a turn with no model of its own runs on it, so no model change happens between turns. */
export const hostModelEnv = (model: string): Record<string, string> => (model === "" ? {} : { [HOST_MODEL_ENV]: model });

type Separators = { readonly kind: string; readonly model?: { readonly from: string | null; readonly to: string | null } | null };

/** The "Model changed" notices of a transcript's turns (`turn.separators`), as "from to to" texts. */
export function modelChanges(turns: readonly { readonly separators?: readonly Separators[] }[]): string[] {
  return turns.flatMap((turn) => (turn.separators ?? []).filter((one) => one.kind === "settings_changed" && one.model != null).map((one) => `${one.model?.from ?? "none"} to ${one.model?.to ?? "none"}`));
}

export type Run = { readonly root: string; readonly workspace: string; readonly dataDir: string; readonly seed: string };

/** A fresh run folder: `<tmp>/agh-e2e-<scenario>-xxxx` with `ws` (where the scripted agent builds plugins), `data` (the app data) and `seed` (fixtures). */
export function newRun(scenario: string): Run {
  const root = mkdtempSync(join(tmpdir(), `agh-e2e-${scenario}-`));
  const run = { root, workspace: join(root, "ws"), dataDir: join(root, "data"), seed: join(root, "seed") };
  for (const dir of Object.values(run)) {
    mkdirSync(dir, { recursive: true });
  }
  return run;
}

/** The file tools a plugin build needs: write for a scripted build, and read, edit and list for an agent that authors its own source. */
export const AUTHOR_TOOLS: readonly string[] = [BuiltinTool.WriteFile, BuiltinTool.EditFile, BuiltinTool.ReadFile, BuiltinTool.ListFiles];

/** The shipped agents put in the app's agents folder (the app reads them from there), with `tools` next to `bash` for the builder only: the one agent that writes. */
function agentsWithFileTools(dataDir: string, tools: readonly string[]): void {
  const from = join(REPO, "config", "agents");
  const to = join(dataDir, "agents");
  mkdirSync(to, { recursive: true });
  for (const file of readdirSync(from).filter((name) => name.endsWith(".agent.yaml"))) {
    const text = readFileSync(join(from, file), "utf8");
    writeFileSync(join(to, file), file.startsWith("builder.") ? text.replace(/enabled: \[bash,/, `enabled: [bash, ${tools.join(", ")},`) : text);
  }
}

/** The desktop plugins yaml with the file tools on the `builtin` row, written to the run's folder; returns its path. */
function pluginsFor(run: Run, tools: readonly string[]): string {
  const parsed = Bun.YAML.parse(readFileSync(DESKTOP_PLUGINS, "utf8")) as { plugins: { id?: string; options?: Record<string, unknown> }[] };
  const builtin = parsed.plugins.find((row) => row.id === "builtin");
  assert(builtin !== undefined, "config/plugins.desktop.yaml has no builtin row");
  builtin.options = { ...(builtin.options ?? {}), tools: [BuiltinTool.Bash, ...tools] };
  const path = join(run.root, "plugins.yaml");
  writeFileSync(path, Bun.YAML.stringify(parsed, null, 2));
  return path;
}

export type Launch = { readonly env?: Record<string, string>; readonly folders?: readonly string[]; /** The file tools of the builder and of the `builtin` row; default `write_file` only. */ readonly fileTools?: readonly string[] };

/**
 * Start the desktop on the run's data folder (the host's default model is the live one when AGH_E2E_MODEL names it, else the scripted one; the specs also set the live one on their chats). The folders given to the file tools (`workspace-folders.json`, full access) are
 * the run's workspace and `folders`. A second launch with the same `run` is a restart on the same data.
 */
export async function launch(scenario: string, run: Run, options: Launch = {}): Promise<Desktop> {
  const folders = [run.workspace, ...(options.folders ?? [])].map((path) => ({ path, access: "full" }));
  writeFileSync(join(run.dataDir, "workspace-folders.json"), JSON.stringify({ folders }, null, 2));
  const tools = options.fileTools ?? [BuiltinTool.WriteFile];
  agentsWithFileTools(run.dataDir, tools);
  const desktop = await startDesktop({ scenario, plugins: pluginsFor(run, tools), dataDir: run.dataDir, env: { ...hostModelEnv(liveModel()), ...options.env } });
  await desktop.page.getByRole("textbox", { name: "Message", exact: true }).first().waitFor({ state: "visible", timeout: 90_000 });
  return desktop;
}

/** The session id of the open chat (route `#/sessions/<id>`), or null. */
export async function sessionIdOf(page: Page): Promise<string | null> {
  return (await page.evaluate<string>("location.hash")).match(/^#\/sessions\/([^/?#]+)/)?.[1] ?? null;
}

export async function goTo(page: Page, hash: string): Promise<void> {
  await page.evaluate(`location.hash = ${JSON.stringify(hash)}`);
}

/** The Tasks screen (route `/board`) and settings (`/settings`). */
export const ROUTE = { board: "#/board", settings: "#/settings" } as const;

export async function newChat(page: Page): Promise<void> {
  await page.getByRole("link", { name: "New chat", exact: true }).click();
  await page.getByRole("textbox", { name: "Message", exact: true }).first().waitFor({ state: "visible", timeout: 30_000 });
}

/** Choose a permission mode ("Full access", "Always ask") in the composer footer's selector. */
export async function setPermission(page: Page, label: string): Promise<void> {
  await page.locator('[data-slot="permission-selector"]').first().click();
  await page.getByRole("menuitemradio", { name: label }).click();
}

/** What must be equal once the plugins are gone: the axe rule ids of the WCAG A and AA rules and the surfaces and nav links of the shell. */
export async function chromeDigest(page: Page): Promise<{ violations: string[]; surfaces: string[]; links: string[] }> {
  const axe = await axeSnapshot(page);
  const found = await page.evaluate<{ surfaces: string[]; links: string[] }>(`({
    surfaces: [...document.querySelectorAll("[data-surface]")].map((one) => one.getAttribute("data-surface")),
    links: [...document.querySelectorAll("nav a, nav button")].map((one) => one.getAttribute("aria-label") ?? one.textContent?.trim() ?? ""),
  })`);
  return { violations: axe.violations.map((one) => one.replace(/:\d+$/, "")), ...found };
}

/**
 * Numbered checks: prints `ok <n> <name> (<seconds>s)`, or `not ok` and the reason, and rethrows so the run fails. With `keepGoing` (the live specs, where
 * one weak answer of a model should not hide the other findings) a failed check is only counted and `finish()` throws at the end.
 */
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

/** The body of a spec file: PENDING (exit 0) without a built app, exit 1 on a failed check, the started processes stopped in every case. */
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


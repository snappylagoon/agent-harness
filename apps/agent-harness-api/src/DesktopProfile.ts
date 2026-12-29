import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import profileText from "../resources/plugins.desktop.yaml" with { type: "text" };

const FILES_MODULE = "@agent-harness/plugin-seams/Files";
export const PROFILE_PLUGIN_DUPLICATE = "profile_plugin_duplicate";
const PROFILE_PLUGINS_FILE = "profile_plugins.yaml";
const DATA_PLACEHOLDER = "${data}";

/** A profile row may name the engine data folder as `${data}` in any string of its options. */
function expandData(value: unknown, data: string): unknown {
  if (typeof value === "string") return value.split(DATA_PLACEHOLDER).join(data);
  if (Array.isArray(value)) return value.map(item => expandData(item, data));
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expandData(item, data)]));
  return value;
}

export function desktopRows(dataDirectory: string, resourceDirectory: string): readonly Record<string, unknown>[] {
  const data = resolve(dataDirectory), resources = resolve(resourceDirectory);
  const profile = Bun.YAML.parse(profileText) as { plugins: Record<string, unknown>[] };
  if (!Array.isArray(profile.plugins)) throw new Error("desktop_profile_unavailable");
  const own=profile.plugins.filter(row=>row.module!==FILES_MODULE);
  const rows=own.some(row=>row.module==="@agent-harness/plugin-secrets")?own:[{id:"managed-normal-secrets",module:"@agent-harness/plugin-secrets",options:{providers:["env"]}},...own];
  const profileFile = join(resources, PROFILE_PLUGINS_FILE);
  if (existsSync(profileFile)) {
    const extra = (Bun.YAML.parse(readFileSync(profileFile, "utf8")) as { plugins?: unknown } | null)?.plugins ?? [];
    if (!Array.isArray(extra)) throw new Error("desktop_profile_unavailable");
    const seen = new Set(rows.map(row => row.id));
    for (const row of extra as Record<string, unknown>[]) {
      if (seen.has(row.id)) throw new Error(`${PROFILE_PLUGIN_DUPLICATE}: ${String(row.id)}`);
      seen.add(row.id);
      rows.push({ ...row, options: expandData(row.options, data) as Record<string, unknown> | undefined });
    }
  }
  return rows.map(row => {
    const options = { ...(row.options as Record<string, unknown> | undefined) };
    switch (row.id) {
      case "anthropic": options.modelsCacheDir = join(data, "gateway"); break;
      case "storage": options.url = `libsql:${join(data, "agent.db").replaceAll("\\", "/")}`; break;
      case "trace-archive": options.dir = join(data, "traces/archive"); break;
      case "models": Object.assign(options, { labs: join(resources, "model_labs.yaml"), providers: join(resources, "model_providers.yaml"), user: join(data, "models.user.yaml") }); break;
      case "agents-directory": options.user = join(data, "agents"); break;
      case "ui-user": options.directory = join(data, "ui"); break;
      case "ui-plugins": options.directory = join(data, "ui-plugins"); break;
      case "skills-authored": options.directory = join(data, "skills"); break;
      case "mcp": options.stateDir = join(data, "mcp"); break;
      case "marketplace": case "bundles": options.stateDir = join(data, "plugins"); break;
      case "claude": case "codex": case "pi": case "grok": case "antigravity": options.stateDir = join(data, "harness-sessions"); break;
    }
    return { ...row, options };
  });
}

const FIXED_PAGE_ORIGINS = ["http://tauri.localhost", "http://localhost:1420"] as const;
declare const __DEV_PORT__: string | undefined;
const PAGE_ORIGINS: readonly string[] = typeof __DEV_PORT__ === "string" && __DEV_PORT__ !== "" ? [...FIXED_PAGE_ORIGINS, `http://localhost:${__DEV_PORT__}`] : FIXED_PAGE_ORIGINS;

export function desktopArguments(argv: readonly string[], resources: string): { data: string; args: string[] } {
  if (argv.length !== 2 || argv[0] !== "--data" || !argv[1] || !/^(?:[a-zA-Z]:[\\/]|\/)/.test(argv[1]) || argv[1].includes("\0")) throw new Error("desktop_arguments_refused");
  const data = resolve(argv[1]);
  return { data, args: ["--data", data, "--host", "127.0.0.1", "--port", "0", ...PAGE_ORIGINS.flatMap(origin => ["--cors-origin", origin]), "--system-prompt", join(resources, "system_prompt.md"), "--system-prompt-dir", data,
    ...["workspaces", "projects", "commands", "prompts"].flatMap(name => [`--${name}`, join(data, name)])] };
}

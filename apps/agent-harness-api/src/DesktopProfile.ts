/** Fixed desktop profile. Mutable user folders remain beside the existing database, independent of owner cwd. */
import { join, resolve } from "node:path";
import profileText from "../../../config/plugins.desktop.yaml" with { type: "text" };

const FILES_MODULE = "@agent-harness/plugin-seams/Files";

export function desktopRows(dataDirectory: string, resourceDirectory: string): readonly Record<string, unknown>[] {
  const data = resolve(dataDirectory), resources = resolve(resourceDirectory);
  const profile = Bun.YAML.parse(profileText) as { plugins: Record<string, unknown>[] };
  if (!Array.isArray(profile.plugins)) throw new Error("desktop_profile_unavailable");
  // Materialize the existing engine-env resolver with its live redactor. No file/DB provider or supplied env map.
  // The engine mounts the file store itself (`serve` hands the host `<data>/files` when it uses this built-in profile); a `files` row would set the seam twice and the host refuses to start.
  const own=profile.plugins.filter(row=>row.module!==FILES_MODULE);
  const rows=own.some(row=>row.module==="@agent-harness/plugin-secrets")?own:[{id:"managed-normal-secrets",module:"@agent-harness/plugin-secrets",options:{providers:["env"]}},...own];
  return rows.map(row => {
    const options = { ...(row.options as Record<string, unknown> | undefined) };
    switch (row.id) {
      case "storage": options.url = `libsql:${join(data, "agent.db").replaceAll("\\", "/")}`; break;
      case "trace-archive": options.dir = join(data, "traces/archive"); break;
      case "models": Object.assign(options, { labs: join(resources, "model_labs.yaml"), providers: join(resources, "model_providers.yaml"), user: join(data, "models.user.yaml") }); break;
      case "agents-directory": options.user = join(data, "agents"); break;
      case "ui-user": options.directory = join(data, "ui"); break;
      case "ui-plugins": options.directory = join(data, "ui-plugins"); break;
      case "skills-authored": options.directory = join(data, "skills"); break;
      case "mcp": options.stateDir = join(data, "mcp"); break;
      case "marketplace": case "bundles": options.stateDir = join(data, "plugins"); break;
    }
    return { ...row, options };
  });
}

/** Origins the app's webview calls the engine from: the packaged Windows app and `tauri dev` (the Vite server). A browser blocks the SDK's authenticated reads from any other origin. */
const FIXED_PAGE_ORIGINS = ["http://tauri.localhost", "http://localhost:1420"] as const;
declare const __DEV_PORT__: string | undefined;
/** A parallel dev run (scripts/DesktopParallel.ts) builds the engine with AGENT_HARNESS_DEV_PORT: its Vite origin is one more page origin. Empty (the default) adds nothing. */
const PAGE_ORIGINS: readonly string[] = typeof __DEV_PORT__ === "string" && __DEV_PORT__ !== "" ? [...FIXED_PAGE_ORIGINS, `http://localhost:${__DEV_PORT__}`] : FIXED_PAGE_ORIGINS;

/** Native installation supplies one data path; every other argument belongs to this fixed entry. */
export function desktopArguments(argv: readonly string[], resources: string): { data: string; args: string[] } {
  if (argv.length !== 2 || argv[0] !== "--data" || !argv[1] || !/^(?:[a-zA-Z]:[\\/]|\/)/.test(argv[1]) || argv[1].includes("\0")) throw new Error("desktop_arguments_refused");
  const data = resolve(argv[1]);
  return { data, args: ["--data", data, "--host", "127.0.0.1", "--port", "0", ...PAGE_ORIGINS.flatMap(origin => ["--cors-origin", origin]), "--system-prompt", join(resources, "system_prompt.md"), "--system-prompt-dir", data,
    ...["workspaces", "projects", "commands", "prompts"].flatMap(name => [`--${name}`, join(data, name)])] };
}

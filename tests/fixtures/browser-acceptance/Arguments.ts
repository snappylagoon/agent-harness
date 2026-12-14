import { isAbsolute, resolve } from "node:path";
export const BrowserAcceptanceMode = { CleanupProbe: "cleanup_probe", Model: "model" } as const;
export type BrowserAcceptanceMode = (typeof BrowserAcceptanceMode)[keyof typeof BrowserAcceptanceMode];
export type BrowserAcceptanceFixture = { mode: typeof BrowserAcceptanceMode.CleanupProbe; directory: string } | { mode: typeof BrowserAcceptanceMode.Model; directory: string; configuration: string };
/** Fixed debug-fixture aliases only. Parent validates task-child identity/ACL and refuses release activation. */
export function browserAcceptanceArguments(input: readonly string[]): { argv: string[]; fixture: BrowserAcceptanceFixture | null; dataDirectory: string | null } {
  const argv: string[] = []; let mode: BrowserAcceptanceMode | null = null, directory: string | null = null, configuration: string | null = null;
  for (let index = 0; index < input.length; index++) {
    const name = input[index]!;
    if (!name.startsWith("--browser-acceptance-")) { argv.push(name); continue; }
    if (name !== "--browser-acceptance-mode" && name !== "--browser-acceptance-dir" && name !== "--browser-acceptance-config") throw new Error("unknown_browser_acceptance_alias");
    const value = input[++index];
    if (!value || value.startsWith("--")) throw new Error("missing_browser_acceptance_alias_value");
    if (name === "--browser-acceptance-mode") { if (mode !== null || value !== BrowserAcceptanceMode.CleanupProbe && value !== BrowserAcceptanceMode.Model) throw new Error("invalid_browser_acceptance_mode"); mode = value; }
    else if (name === "--browser-acceptance-dir") { if (directory !== null || !isAbsolute(value)) throw new Error("invalid_browser_acceptance_directory"); directory = value; }
    else { if (configuration !== null || !isAbsolute(value)) throw new Error("invalid_browser_acceptance_configuration"); configuration = value; }
  }
  if ((mode === null) !== (directory === null)) throw new Error("paired_browser_acceptance_aliases_required");
  if (mode === BrowserAcceptanceMode.Model ? configuration === null : configuration !== null) throw new Error("fixed_model_configuration_required");
  if (mode === BrowserAcceptanceMode.Model && resolve(configuration!) !== resolve(directory!, "configuration.json")) throw new Error("fixed_configuration_child_required");
  const data = argv.flatMap((name, index) => name === "--data" ? [argv[index + 1]] : []);
  if (data.length > 1 || data.some(value => !value || value.startsWith("--") || !isAbsolute(value))) throw new Error("invalid_browser_acceptance_data_directory");
  if (mode !== null) {
    const remaining = argv.filter((value, index) => value !== "--check" && value !== "--help" && value !== "--data" && argv[index - 1] !== "--data");
    if (data.length !== 1 || remaining.length !== 0) throw new Error("fixed_fixture_serve_arguments_required");
  }
  const fixture: BrowserAcceptanceFixture | null = mode === null ? null : mode === BrowserAcceptanceMode.CleanupProbe ? { mode, directory: directory! } : { mode, directory: directory!, configuration: configuration! };
  return { argv, fixture, dataDirectory: data[0] ?? null };
}

/** Fixed trusted Serve settings, derived only after the external argv gate; never accepted from a model/record override. */
export function browserAcceptanceServeArguments(parsed: ReturnType<typeof browserAcceptanceArguments>): string[] {
  if (parsed.fixture === null) return parsed.argv;
  if (parsed.dataDirectory === null || !isAbsolute(parsed.dataDirectory)) throw new Error("fixed_fixture_data_required");
  const data = resolve(parsed.dataDirectory);
  return ["--data", data, "--host", "127.0.0.1", "--port", "0", "--cors-origin", "http://tauri.localhost",
    ...["workspaces", "projects", "commands", "prompts"].flatMap(name => [`--${name}`, resolve(data, name)]),
    ...parsed.argv.filter(value => value === "--help" || value === "--check")];
}

import { isAbsolute } from "node:path";
/** Fixed debug-fixture aliases only. Parent validates task-child identity/ACL and refuses release activation. */
export function browserAcceptanceArguments(input: readonly string[]): { argv: string[]; probeDirectory: string | null; dataDirectory: string | null } {
  const argv: string[] = []; let mode: string | null = null, directory: string | null = null;
  for (let index = 0; index < input.length; index++) {
    const name = input[index]!;
    if (!name.startsWith("--browser-acceptance-")) { argv.push(name); continue; }
    if (name !== "--browser-acceptance-mode" && name !== "--browser-acceptance-dir") throw new Error("unknown_browser_acceptance_alias");
    const value = input[++index];
    if (!value || value.startsWith("--")) throw new Error("missing_browser_acceptance_alias_value");
    if (name === "--browser-acceptance-mode") { if (mode !== null || value !== "cleanup_probe") throw new Error("invalid_browser_acceptance_mode"); mode = value; }
    else { if (directory !== null || !isAbsolute(value)) throw new Error("invalid_browser_acceptance_directory"); directory = value; }
  }
  if ((mode === null) !== (directory === null)) throw new Error("paired_browser_acceptance_aliases_required");
  const data = argv.flatMap((name, index) => name === "--data" ? [argv[index + 1]] : []);
  if (data.length > 1 || data.some(value => !value || value.startsWith("--") || !isAbsolute(value))) throw new Error("invalid_browser_acceptance_data_directory");
  return { argv, probeDirectory: directory, dataDirectory: data[0] ?? null };
}

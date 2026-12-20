
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

const cargoBin = join(process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "bin");
const path = process.env.PATH ?? process.env.Path ?? "";
const env:Record<string,string|undefined> = { ...process.env, PATH: existsSync(cargoBin) && !path.split(delimiter).includes(cargoBin) ? `${path}${delimiter}${cargoBin}` : path };
delete env.DEEPSEEK_API_KEY;
delete env.OPENROUTER_API_KEY;

const child = Bun.spawn(["bun", "x", "tauri", ...process.argv.slice(2)], { env, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
process.exit(await child.exited);

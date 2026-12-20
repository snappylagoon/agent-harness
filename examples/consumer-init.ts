import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const dir = args.find((arg, at) => !arg.startsWith("--") && !(args[at - 1] ?? "").startsWith("--"));
if (dir === undefined) {
  console.error("usage: bun examples/consumer-init.ts <dir> [--name <package name>] [--packages core,agent,...]");
  process.exit(2);
}
const target = resolve(dir);
if (existsSync(join(target, "package.json"))) {
  console.error(`${target} already has a package.json; pick an empty folder`);
  process.exit(2);
}

const packagesDir = join(import.meta.dir, "..", "packages").replaceAll("\\", "/");
type Manifest = { name: string; dependencies?: Record<string, string> };
const manifests = new Map<string, { folder: string; manifest: Manifest }>();
for (const folder of readdirSync(packagesDir)) {
  const file = join(packagesDir, folder, "package.json");
  if (existsSync(file)) {
    const manifest = JSON.parse(readFileSync(file, "utf8")) as Manifest;
    manifests.set(manifest.name, { folder, manifest });
  }
}
const named = (flag("packages") ?? "core,agent,sessions,storage,kernel,harnesses").split(",").map((part) => part.trim());
const direct = named.map((part) => {
  const found = [...manifests.values()].find((entry) => entry.manifest.name === part || entry.folder === part || entry.manifest.name === `@agent-harness/${part}`);
  if (found === undefined) {
    throw new Error(`no package '${part}' under ${packagesDir}`);
  }
  return found;
});

const needed = new Map<string, string>();
const visit = (entry: { folder: string; manifest: Manifest }): void => {
  if (needed.has(entry.manifest.name)) return;
  needed.set(entry.manifest.name, entry.folder);
  for (const [name, range] of Object.entries(entry.manifest.dependencies ?? {})) {
    const sibling = manifests.get(name);
    if (range.startsWith("workspace:") && sibling !== undefined) visit(sibling);
  }
};
direct.forEach(visit);

const manifest = {
  name: flag("name") ?? "my-consumer",
  private: true,
  type: "module",
  workspaces: [...needed.values()].map((folder) => `${packagesDir}/${folder}`),
  dependencies: {
    ...Object.fromEntries(direct.map((entry) => [entry.manifest.name, "workspace:*"])),
    zod: "^4.6.7",
  },
  devDependencies: { "@types/bun": "^1.4.5", typescript: "^7.0.2" },
};
const tsconfig = {
  compilerOptions: {
    target: "ESNext",
    module: "Preserve",
    moduleResolution: "bundler",
    lib: ["ESNext"],
    types: ["bun"],
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    allowImportingTsExtensions: true,
    verbatimModuleSyntax: true,
  },
  include: ["src"],
};

mkdirSync(join(target, "src"), { recursive: true });
writeFileSync(join(target, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
writeFileSync(join(target, "tsconfig.json"), `${JSON.stringify(tsconfig, null, 2)}\n`);
writeFileSync(join(target, "bunfig.toml"), '[install]\nlinker = "hoisted"\n');
copyFileSync(join(dirname(import.meta.path), "minimal-cli.ts"), join(target, "src", "main.ts"));
console.log(`consumer written to ${target}\n  workspaces: ${[...needed.keys()].join(", ")}\nnext:\n  cd ${target}\n  bun install\n  bun src/main.ts\n  bunx tsc -p .`);

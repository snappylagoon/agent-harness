import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";


const dirs: string[] = [];

export function temp(prefix = "mk-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

export function cleanTemp(): void {
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
    }
  }
}

export function put(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

export interface IBundleSpec {
  readonly name: string;
  readonly version?: string;
  readonly manifest?: Record<string, unknown>;
  readonly skills?: Record<string, string>;
  readonly commands?: Record<string, string>;
  readonly files?: Record<string, string>;
}

export function bundle(root: string, spec: IBundleSpec): string {
  put(root, ".claude-plugin/plugin.json", JSON.stringify({ name: spec.name, ...(spec.version === undefined ? {} : { version: spec.version }), ...spec.manifest }));
  for (const [name, body] of Object.entries(spec.skills ?? {})) {
    put(root, `skills/${name}/SKILL.md`, `---\ndescription: The ${name} skill\n---\n${body}`);
  }
  for (const [name, body] of Object.entries(spec.commands ?? {})) {
    put(root, `commands/${name}.md`, `---\ndescription: The ${name} command\n---\n${body}`);
  }
  for (const [path, content] of Object.entries(spec.files ?? {})) {
    put(root, path, content);
  }
  return root;
}

export function catalogue(root: string, name: string, plugins: readonly Record<string, unknown>[]): string {
  put(root, ".claude-plugin/marketplace.json", JSON.stringify({ name, plugins }));
  return root;
}

const git = (cwd: string, ...args: string[]): string => {
  const done = Bun.spawnSync(["git", "-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (done.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${done.stderr.toString()}`);
  }
  return done.stdout.toString().trim();
};

export function commitAll(root: string, message = "commit"): string {
  if (Bun.spawnSync(["git", "rev-parse", "--git-dir"], { cwd: root, stdout: "pipe", stderr: "pipe" }).exitCode !== 0) {
    git(root, "init", "-q");
  }
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", message);
  return git(root, "rev-parse", "HEAD");
}

export const fileUrl = (root: string): string => `file:///${root.replaceAll("\\", "/")}`;

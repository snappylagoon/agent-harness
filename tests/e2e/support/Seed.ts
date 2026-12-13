// Fixtures on disk for the proofs. The sidecar's port and token are not discoverable from the test (the app keeps them in the page), so a project and
// a chat are made through the UI by the spec; this file only builds the folders they point at.
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...args], { cwd, stdio: "ignore" });
}

/** A folder `<root>/<name>` that is a git repo with one committed file. */
export function makeRepo(root: string, name: string, files: Record<string, string> = { "README.md": `# ${name}\n` }): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

/** A project of two repos side by side under `<root>/project`: `alpha` (src/, docs/) and `beta`. */
export function seedProject(root: string): { projectDir: string; alpha: string; beta: string } {
  const projectDir = join(root, "project");
  const alpha = makeRepo(projectDir, "alpha", { "README.md": "# alpha\n", "src/main.ts": "export {};\n", "docs/notes.md": "notes\n" });
  const beta = makeRepo(projectDir, "beta", { "README.md": "# beta\n", "lib/util.ts": "export {};\n" });
  return { projectDir, alpha, beta };
}

/**
 * The path-escape fixture: `<root>/escape/inside` is the granted root; `<root>/escape/secret.txt` is outside it; `inside/link-out` is a symlink to the
 * outside folder (a directory junction on Windows, which needs no privilege). Returns the three paths.
 */
export function seedEscape(root: string): { inside: string; outside: string; link: string } {
  const base = join(root, "escape");
  const inside = join(base, "inside");
  const outside = join(base, "outside");
  mkdirSync(inside, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(inside, "ok.txt"), "ok\n");
  writeFileSync(join(outside, "secret.txt"), "secret\n");
  const link = join(inside, "link-out");
  symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
  return { inside, outside, link };
}

/** A folder with `count` small files (`f0000.txt`...) spread over ten subfolders, for the 1000-entries proof. */
export function seedManyFiles(root: string, count: number = 1000): string {
  const dir = join(root, "many");
  for (let index = 0; index < count; index++) {
    const sub = join(dir, `d${index % 10}`);
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sub, `f${String(index).padStart(4, "0")}.txt`), "x");
  }
  return dir;
}

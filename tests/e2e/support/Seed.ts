import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...args], { cwd, stdio: "ignore" });
}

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

export function seedProject(root: string): { projectDir: string; alpha: string; beta: string } {
  const projectDir = join(root, "project");
  const alpha = makeRepo(projectDir, "alpha", { "README.md": "# alpha\n", "src/main.ts": "export {};\n", "docs/notes.md": "notes\n" });
  const beta = makeRepo(projectDir, "beta", { "README.md": "# beta\n", "lib/util.ts": "export {};\n" });
  return { projectDir, alpha, beta };
}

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

export function seedManyFiles(root: string, count: number = 1000): string {
  const dir = join(root, "many");
  for (let index = 0; index < count; index++) {
    const sub = join(dir, `d${index % 10}`);
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sub, `f${String(index).padStart(4, "0")}.txt`), "x");
  }
  return dir;
}

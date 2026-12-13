import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { registrySkills } from "@agent-harness/plugin-agent/Host";

// A skill with `paths` is offered only in a session whose working folder holds a matching file (docs/specs/SKILLS_AND_MARKETPLACE_PLAN.md, S4).

const dirs: string[] = [];
const kernels: IKernel[] = [];

afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "skill-paths-"));
  dirs.push(dir);
  return dir;
};

const file = (root: string, path: string): void => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), "x");
};

async function names(workspace: string | null): Promise<string[]> {
  const root = temp();
  mkdirSync(join(root, "ts-only"));
  writeFileSync(join(root, "ts-only", "SKILL.md"), "---\ndescription: d\npaths: src/**/*.ts\n---\nbody");
  mkdirSync(join(root, "always"));
  writeFileSync(join(root, "always", "SKILL.md"), "---\ndescription: d\n---\nbody");
  const kernel = await bootHarness({ plugins: [{ id: "dir", module: "@agent-harness/plugin-skills/Directory", options: { directory: root } }] as never });
  kernels.push(kernel);
  return registrySkills(kernel.root, workspace).map((skill) => skill.name).sort();
}

test.each<[what: string, files: readonly string[], expected: readonly string[]]>([
  ["a matching file turns the skill on", ["src/deep/a.ts"], ["always", "ts-only"]],
  ["a file that does not match leaves it off", ["src/a.md", "lib/b.ts"], ["always"]],
  ["an empty folder leaves it off", [], ["always"]],
])("%s", async (_what, files, expected) => {
  const workspace = temp();
  for (const path of files) {
    file(workspace, path);
  }
  expect(await names(workspace)).toEqual([...expected]);
});

test("a session with no working folder is offered the skills without paths only", async () => {
  expect(await names(null)).toEqual(["always"]);
});

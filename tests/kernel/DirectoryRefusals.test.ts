import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";

// "Keep the last good version, refuse the bad one" for the skills and models directories: a bad edit keeps the last good set serving
// and is announced once as an event naming the file, like commands (`commands/refused`) and prompts (`prompts/refused`).

const dirs: string[] = [];
const kernels: IKernel[] = [];

afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "refusals-"));
  dirs.push(dir);
  return dir;
};

async function until(check: () => boolean, what: string, ms = 6000): Promise<void> {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`STALE: ${what}`);
}

type Refusal = { readonly path?: string; readonly message: string };

async function boot(module: string, options: Record<string, unknown>, event: string): Promise<{ kernel: IKernel; refusals: Refusal[] }> {
  const kernel = await bootHarness({ plugins: [{ id: "dir", module, options }] as never });
  kernels.push(kernel);
  const refusals: Refusal[] = [];
  (kernel.root as unknown as { on(name: string, listener: (refusal: Refusal) => void): void }).on(event, (refusal) => void refusals.push(refusal));
  kernel.watch();
  return { kernel, refusals };
}

describe("the skills directory", () => {
  const skill = (name: string): string => `---\nname: ${name}\ndescription: ${name} skill\n---\nDo ${name}`;

  test("a bad edit is refused by file, the last good skill keeps serving, and a good edit follows", async () => {
    const dir = folder();
    mkdirSync(join(dir, "review"));
    writeFileSync(join(dir, "review", "SKILL.md"), skill("review"));
    const { kernel, refusals } = await boot("@agent-harness/plugin-skills/Directory", { directory: dir }, "skills/refused");
    expect(kernel.root.skills.list().map((row) => row.id)).toEqual(["review"]);

    writeFileSync(join(dir, "review", "SKILL.md"), "---\nname: [unclosed\n---\nbody");
    await until(() => refusals.length > 0, "the bad skill is refused");
    expect(refusals[0]?.message).toContain("SKILL.md");
    expect(kernel.root.skills.list().map((row) => row.id)).toEqual(["review"]);

    writeFileSync(join(dir, "review", "SKILL.md"), skill("review2"));
    await until(() => kernel.root.skills.list().some((row) => row.id === "review2"), "the good edit is followed");
  });

  test("the same bad file is said once; fixed and broken again it is said again", async () => {
    const dir = folder();
    mkdirSync(join(dir, "review"));
    writeFileSync(join(dir, "review", "SKILL.md"), skill("review"));
    const { kernel, refusals } = await boot("@agent-harness/plugin-skills/Directory", { directory: dir }, "skills/refused");
    const bad = "---\nname: [unclosed\n---\nbody";
    writeFileSync(join(dir, "review", "SKILL.md"), bad);
    await until(() => refusals.length === 1, "refused once");
    writeFileSync(join(dir, "review", "SKILL.md"), `${bad}\n`);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(refusals.length).toBe(1);
    writeFileSync(join(dir, "review", "SKILL.md"), skill("review"));
    await until(() => kernel.root.skills.list().length === 1, "fixed");
    await new Promise((resolve) => setTimeout(resolve, 300));
    writeFileSync(join(dir, "review", "SKILL.md"), bad);
    await until(() => refusals.length === 2, "refused again after a fix");
  });
});

describe("the models catalogue", () => {
  test("a bad edit of a model file is refused by file and the last good models keep serving", async () => {
    const dir = folder();
    const labs = join(dir, "model_labs.yaml");
    const providers = join(dir, "model_providers.yaml");
    copyFileSync(join(import.meta.dir, "..", "..", "config", "model_labs.yaml"), labs);
    copyFileSync(join(import.meta.dir, "..", "..", "config", "model_providers.yaml"), providers);
    const { kernel, refusals } = await boot("@agent-harness/plugin-models/Catalogue", { labs, providers }, "models/refused");
    const before = kernel.root.models.list().length;
    expect(before).toBeGreaterThan(0);

    writeFileSync(labs, "labs: [unclosed\n");
    await until(() => refusals.length > 0, "the bad models file is refused");
    expect(refusals[0]?.message).toContain("model_labs.yaml");
    expect(kernel.root.models.list().length).toBe(before);
  });
});

describe("the prompts directory", () => {
  test("a file fixed and then broken the same way is announced again, and the last good prompt serves meanwhile", async () => {
    const dir = folder();
    const good = readFileSync(join(import.meta.dir, "..", "..", "config", "prompts", "examples", "op_title_generate.md"), "utf8");
    const bad = "---\nname: [broken\n---\nbody";
    writeFileSync(join(dir, "op_title_generate.md"), good);
    const { kernel, refusals } = await boot("@agent-harness/plugin-prompts/Directory", { directory: dir }, "prompts/refused");
    const served = (): string | undefined => kernel.root.prompts.get("op_title_generate")?.template;
    const original = served();
    expect(original).toBeDefined();

    writeFileSync(join(dir, "op_title_generate.md"), bad);
    await until(() => refusals.length === 1, "refused");
    expect(refusals[0]?.message).toContain("op_title_generate");
    expect(served()).toBe(original);

    writeFileSync(join(dir, "op_title_generate.md"), good.replace(/\n$/, "\n\nA changed line.\n"));
    await until(() => served() !== original, "fixed");
    writeFileSync(join(dir, "op_title_generate.md"), bad);
    await until(() => refusals.length === 2, "refused again after a fix");
  }, 20000);

  test("with `watch` a file saved into the folder is served though the kernel does not watch", async () => {
    const dir = folder();
    const kernel = await bootHarness({ plugins: [{ id: "dir", module: "@agent-harness/plugin-prompts/Directory", options: { directory: dir, watch: true } }] as never });
    kernels.push(kernel);
    writeFileSync(join(dir, "op_decide.md"), "---\nplain: true\n---\nAnswer yes or no.");
    await until(() => kernel.root.prompts.get("op_decide")?.template === "Answer yes or no.", "a saved file is the prompt");
  });
});

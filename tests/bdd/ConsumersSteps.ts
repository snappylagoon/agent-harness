import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { StepRegistry } from "./Gherkin";

const EXAMPLES = join(import.meta.dir, "..", "..", "examples");

/** A run of one example as its own process, and the consumer project the preparation script wrote. */
export class ConsumersWorld {
  stdout = "";
  code: number | null = null;
  project: string | null = null;

  runExample(file: string, args: string[]): void {
    const done = spawnSync(process.execPath, [join(EXAMPLES, file), ...args], { encoding: "utf8", timeout: 30_000 });
    this.stdout = done.stdout;
    this.code = done.status;
    if (done.status !== 0) {
      this.stdout += `\n[stderr] ${done.stderr}`;
    }
  }

  manifest(): { workspaces: string[]; dependencies: Record<string, string> } {
    return JSON.parse(readFileSync(join(this.project!, "package.json"), "utf8"));
  }
}

export const consumerSteps = new StepRegistry<ConsumersWorld>();

consumerSteps.step("I run the example {string} with arguments {string}", (world: ConsumersWorld, file: string, args: string) => {
  world.runExample(file, args.split(" "));
});

consumerSteps.step("I run the example {string} with no arguments", (world: ConsumersWorld, file: string) => {
  world.runExample(file, []);
});

consumerSteps.step("the example exits with code {int}", (world: ConsumersWorld, code: number) => {
  expect({ code: world.code, output: world.stdout }).toMatchObject({ code });
});

consumerSteps.step("the example prints {string}", (world: ConsumersWorld, text: string) => {
  expect(world.stdout).toContain(text);
});

consumerSteps.step("I prepare a consumer project asking for the package {string}", (world: ConsumersWorld, name: string) => {
  const parent = mkdtempSync(join(tmpdir(), "consumer-init-"));
  world.project = join(parent, "app");
  world.runExample("consumer-init.ts", [world.project, "--packages", name]);
  expect(world.code).toBe(0);
});

consumerSteps.step("the consumer manifest has the workspaces {string}", (world: ConsumersWorld, names: string) => {
  const folders = world.manifest().workspaces.map((path) => path.split("/").pop());
  expect(folders).toEqual(names.split(", "));
});

consumerSteps.step("the consumer manifest depends on {string} as {string}", (world: ConsumersWorld, name: string, range: string) => {
  expect(world.manifest().dependencies[name]).toBe(range);
});

consumerSteps.step("the consumer project has the files {string}", (world: ConsumersWorld, files: string) => {
  for (const file of files.split(", ")) {
    expect(existsSync(join(world.project!, file))).toBe(true);
  }
});

import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { INTERNAL_SKILLS } from "@agent-harness/plugin-skills/Internal";

// The `skills-internal` plugin: the skills that explain how to configure the harness, embedded in the program.

const kernels: IKernel[] = [];

afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
});

const SKILLS_FOLDER = join(import.meta.dir, "../../config/skills");

describe("the internal skills", () => {
  test("are every config/skills/agha-* folder, browser-requests and computer-requests, with the text of its SKILL.md", () => {
    const folders = readdirSync(SKILLS_FOLDER, { withFileTypes: true }).filter((entry) => entry.isDirectory() && (entry.name.startsWith("agha-") || entry.name === "browser-requests" || entry.name === "computer-requests")).map((entry) => entry.name).sort();
    expect(Object.keys(INTERNAL_SKILLS).sort()).toEqual(folders);
    for (const name of folders) {
      expect(INTERNAL_SKILLS[name]).toBe(readFileSync(join(SKILLS_FOLDER, name, "SKILL.md"), "utf8"));
    }
  });

  test("are registered by the plugin, each with a description and a body", async () => {
    const kernel = await bootHarness({ plugins: [{ id: "internal", module: "@agent-harness/plugin-skills/Internal" }] as never });
    kernels.push(kernel);
    for (const name of Object.keys(INTERNAL_SKILLS)) {
      const entry = kernel.root.skills.get(name);
      expect(entry?.description).not.toBe("");
      expect(entry?.render()).toContain("# ");
    }
  });
});

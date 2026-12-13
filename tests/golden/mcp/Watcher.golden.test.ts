import { goldenLabel } from "../support/Titles";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { PLUGIN_EVENTS, collectPluginEvents } from "../support/PluginEvents";
import type { PluginEventCollector } from "../support/PluginEvents";

// G30 (offline): the skills hot-reload watcher. With `kernel.watch()` an edit, an addition or a removal of a skill folder is seen without a restart; a folder that
// no longer loads is named in `skills/refused` and the last good set keeps serving; a loaded skill with something left out is named in `skills/warned`.

const kernels: IKernel[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

const skillText = (description: string, extra = ""): string => `---\ndescription: ${description}\n${extra}---\nBody of the skill.\n`;
const put = (directory: string, name: string, text: string): string => {
  mkdirSync(join(directory, name), { recursive: true });
  writeFileSync(join(directory, name, "SKILL.md"), text);
  return join(directory, name, "SKILL.md");
};

/** A watched kernel on a temp folder holding the skills `alpha` and `beta`; the collector starts after the first mount. */
async function watched(): Promise<{ kernel: IKernel; directory: string; events: PluginEventCollector }> {
  const dir = mkdtempSync(join(tmpdir(), "golden-skills-"));
  dirs.push(dir);
  const directory = join(dir, "skills");
  put(directory, "alpha", skillText("Alpha one"));
  put(directory, "beta", skillText("Beta one"));
  const kernel = await bootHarness({ plugins: [{ id: "skills", module: "@agent-harness/plugin-skills/Directory", options: { directory } }] as never });
  kernels.push(kernel);
  const events = collectPluginEvents(kernel.root as never);
  kernel.watch();
  return { kernel, directory, events };
}

async function until(check: () => boolean, step: string, ms = 10_000): Promise<void> {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  console.error(`STALE: ${step}`);
  throw new Error(`STALE: ${step}`);
}

type Case = { readonly name: string; readonly change: (directory: string) => void; readonly done: (kernel: IKernel) => boolean };
const description = (kernel: IKernel, id: string): string | undefined => kernel.root.skills.get(id)?.description;

describe(`${goldenLabel("G30")}: the skills watcher`, () => {
  test.each<Case>([
    { name: "an edited SKILL.md shows its new text", change: (d) => void put(d, "alpha", skillText("Alpha two")), done: (k) => description(k, "alpha") === "Alpha two" },
    { name: "an added skill folder is listed", change: (d) => void put(d, "gamma", skillText("Gamma one")), done: (k) => k.root.skills.has("gamma") },
    { name: "a removed SKILL.md (a folder removed in one go is not seen by the Windows watcher, observed with Bun 1.4.5) drops the skill", change: (d) => rmSync(join(d, "beta", "SKILL.md")), done: (k) => !k.root.skills.has("beta") },
  ])("$name without a restart, and nothing is refused", async ({ change, done }) => {
    const { kernel, directory, events } = await watched();
    change(directory);
    await until(() => done(kernel), "the skills list follows the change");
    expect(events.count(PLUGIN_EVENTS.SkillsRefused)).toBe(0);
  }, 20_000);

  test("a SKILL.md with broken front matter is refused once, named, and the other skills keep serving", async () => {
    const { kernel, directory, events } = await watched();
    const file = put(directory, "alpha", "---\ndescription: [unclosed\n---\nBody.\n");
    await until(() => events.count(PLUGIN_EVENTS.SkillsRefused) > 0, "the broken skill is refused");
    expect(events.count(PLUGIN_EVENTS.SkillsRefused)).toBe(1);
    expect((events.events[0]!.args[0] as { path: string }).path).toBe(file);
    expect(description(kernel, "alpha")).toBe("Alpha one");
    expect(description(kernel, "beta")).toBe("Beta one");
  });

  test("a front matter field the loader does not know loads the skill and is named in skills/warned", async () => {
    const { kernel, directory, events } = await watched();
    const file = put(directory, "alpha", skillText("Alpha two", "colour: red\n"));
    await until(() => events.count(PLUGIN_EVENTS.SkillsWarned) > 0, "the skill is warned about");
    expect((events.events.find((event) => event.name === PLUGIN_EVENTS.SkillsWarned)!.args[0] as { path: string }).path).toBe(file);
    expect(description(kernel, "alpha")).toBe("Alpha two");
    expect(events.count(PLUGIN_EVENTS.SkillsRefused)).toBe(0);
  });
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Service, UI_CONTRACT, bootHarness } from "@agent-harness/kernel";
import type { IKernel, IVersionRecordOptions } from "@agent-harness/kernel";
import { restoreSnapshot } from "@agent-harness/plugin-ui/Store";
import { scaffoldManifest } from "@agent-harness/plugin-ui/Tools";
import type { IUiToolRun, UiToolRunResult } from "@agent-harness/plugin-ui/Tools";

// `ui-tools`: the tools the agent builds a UI plugin with (docs/UI_PLUGINS.md): scaffold, validate, install, list, disable, restore.

const host = { hostContract: 3, hostVersion: "0.1.0" };
let kernel: IKernel | undefined;
let work = "";
let live = "";
let space = "";
/** What the fake child `bun` does: the test sets it. The default writes module.js and finds no problem. */
let fakeRun: (run: IUiToolRun) => UiToolRunResult;
const built: IUiToolRun[] = [];

/** A `versions` seam that keeps what it is given and restores through the plugin's own restore path. */
class StubVersions extends Service {
  readonly kept: Record<string, unknown>[] = [];
  constructor(kernelOf: IKernel) {
    super(kernelOf.root, "versions");
  }
  async record(_kind: string, _key: string, content: Record<string, unknown> | null, _options: IVersionRecordOptions): Promise<{ version: number; changed: boolean }> {
    this.kept.push(content ?? {});
    return { version: this.kept.length, changed: true };
  }
  async restore(_kind: string, _key: string, version: number): Promise<{ version: number; changed: boolean }> {
    const result = restoreSnapshot(live, this.kept[version - 1]!, host);
    if (!result.ok) {
      throw new Error(result.problems.join("; "));
    }
    this.kept.push(this.kept[version - 1]!);
    return { version: this.kept.length, changed: true };
  }
  register(): void {}
}

beforeEach(async () => {
  work = mkdtempSync(join(tmpdir(), "ui-tools-test-"));
  live = join(work, "live");
  space = join(work, "space");
  mkdirSync(space);
  built.length = 0;
  fakeRun = (run) => {
    writeFileSync(join(run.cwd, "module.js"), "export default () => null;\n");
    return { status: "done", code: 0, output: "" };
  };
  kernel = await bootHarness({
    plugins: [
      { id: "ui-plugins", module: "@agent-harness/plugin-ui/Plugins", options: { directory: live, create: true, hostVersion: host.hostVersion } },
      { id: "ui-tools", module: "@agent-harness/plugin-ui/Tools", options: {
          directory: live,
          hostVersion: host.hostVersion,
          runner: async (run: IUiToolRun) => {
            built.push(run);
            return fakeRun(run);
          },
        },
      },
    ] as never,
  });
  new StubVersions(kernel);
});
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
  rmSync(work, { recursive: true, force: true });
});

const call = async (name: string, input: Record<string, unknown>): Promise<string> => String(await kernel!.root.tools.get(name)!.handler(input, {} as never));
const answer = async (name: string, input: Record<string, unknown>): Promise<Record<string, any>> => JSON.parse(await call(name, input));
const scaffold = async (id = "acme"): Promise<string> => {
  await call("ui_plugin_write", { op: "scaffold", plugin_id: id, name: "Acme", workspace: space });
  return join(space, id);
};
const statusOf = async (id: string): Promise<string | undefined> => (await answer("ui_plugin_read", { op: "list" })).items.find((item: { id: string }) => item.id === id)?.status;
const versions = (): StubVersions => kernel!.root.get("versions") as unknown as StubVersions;

describe("the ui plugin tools", () => {
  test("the write tools ask, the reading ones do not", () => {
    const access = (name: string): string | undefined => kernel!.root.tools.get(name)?.access;
    expect(["ui_plugin_write"].map(access)).toEqual(["write"]);
    expect(["ui_plugin_read"].map(access)).toEqual(["read"]);
  });

  test("scaffold writes a valid folder in the workspace, equal to the shipped template", async () => {
    const folder = await scaffold();
    expect(readdirSync(folder).sort()).toEqual(["CHANGELOG.md", "CONTRACT.md", "sdk.d.ts", "ui.plugin.json"]);
    expect((await answer("ui_plugin_read", { op: "validate", folder })).ok).toBe(true);
    const template = JSON.parse(readFileSync(join(import.meta.dir, "../../config/skills/agha-ui-plugin/templates/ui.plugin.json"), "utf8"));
    expect(scaffoldManifest("my-plugin", "My plugin")).toEqual(template);
  });

  test.each([
    ["manifest", "app.nav.item"],
    ["module", "app.sidebar.right"],
    ["composer", "chat.composer"],
  ])("scaffold %s carries sdk.d.ts and a CONTRACT.md for %s, and says they are read only", async (template, slot) => {
    const said = await call("ui_plugin_write", { op: "scaffold", plugin_id: "ctx", name: "Ctx", workspace: space, template });
    const folder = join(space, "ctx");
    expect(said).toContain("read only");
    expect(readFileSync(join(folder, "sdk.d.ts"), "utf8")).toContain("UiPluginApi");
    expect(readFileSync(join(folder, "CONTRACT.md"), "utf8")).toContain(`Contract of the slot \`${slot}\``);
  });

  test("ui_plugin_read op docs answers a topic, and validate lists the valid slots for a wrong one", async () => {
    expect(await call("ui_plugin_read", { op: "docs", topic: "slot:chat.composer" })).toContain("Protected surfaces");
    const folder = await scaffold();
    const path = join(folder, "ui.plugin.json");
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    manifest.entries[0].slot = "app.nav.itm";
    writeFileSync(path, JSON.stringify(manifest));
    const result = await answer("ui_plugin_read", { op: "validate", folder });
    expect(result.problems.join("\n")).toContain("available: ");
  });

  test.each([
    ["the live folder", () => live, "acme", "live plugins folder"],
    ["an existing folder", () => space, "taken", "exists"],
    ["an id off the grammar", () => space, "Bad Id", "not a plugin id"],
  ])("scaffold refuses %s", async (_name, workspace, id, message) => {
    mkdirSync(join(space, "taken"));
    await expect(call("ui_plugin_write", { op: "scaffold", plugin_id: id, name: "X", workspace: workspace() })).rejects.toThrow(message);
  });

  test("validate gives the validator's exact sentence, and a clean answer after the fix", async () => {
    const folder = await scaffold();
    const path = join(folder, "ui.plugin.json");
    const good = readFileSync(path, "utf8");
    writeFileSync(path, good.replace('"slot": "settings.tab"', '"slot": "app.nowhere"'));
    const broken = await answer("ui_plugin_read", { op: "validate", folder });
    expect(broken.ok).toBe(false);
    expect(broken.problems[0]).toStartWith(`entry "acme.settings": slot`);
    writeFileSync(path, good);
    expect(await answer("ui_plugin_read", { op: "validate", folder })).toMatchObject({ ok: true, problems: [], plugin: "acme" });
  });

  test("install as preview then active records versions 1 and 2, and the plugin is listed", async () => {
    const folder = await scaffold();
    expect(await answer("ui_plugin_write", { op: "install", folder })).toMatchObject({ application: "applied", plugin: "acme", document_version: 1, next_step: expect.stringContaining("updates by itself") });
    expect(await statusOf("acme")).toBe("preview");
    expect(await answer("ui_plugin_write", { op: "install", folder, status: "active" })).toMatchObject({ application: "applied", document_version: 2 });
    expect(await statusOf("acme")).toBe("active");
    expect(versions().kept).toHaveLength(2);
  });

  test("an incompatible plugin is failed with the refusal and writes nothing", async () => {
    const folder = await scaffold();
    const path = join(folder, "ui.plugin.json");
    writeFileSync(path, readFileSync(path, "utf8").replace('"contract": 1', '"contract": 99'));
    const result = await answer("ui_plugin_write", { op: "install", folder });
    expect(result).toMatchObject({ application: "failed", refusal: { code: "incompatible", unmet: { contract: { need: 99, have: UI_CONTRACT } } } });
    expect(existsSync(join(live, "acme"))).toBe(false);
    expect(versions().kept).toHaveLength(0);
  });

  test("disable turns it off and restoring version 1 brings it back", async () => {
    const folder = await scaffold();
    await call("ui_plugin_write", { op: "install", folder, status: "active" });
    expect(await answer("ui_plugin_write", { op: "disable", id: "acme" })).toMatchObject({ application: "applied" });
    expect(await statusOf("acme")).toBe("disabled");
    expect(await answer("ui_plugin_write", { op: "restore", id: "acme", version: 1 })).toMatchObject({ application: "applied", document_version: 2 });
    expect(await statusOf("acme")).toBe("active");
  });

  describe("a code module", () => {
    const moduleFolder = async (id = "mod"): Promise<string> => {
      await call("ui_plugin_write", { op: "scaffold", plugin_id: id, name: "Mod", workspace: space, template: "module" });
      return join(space, id);
    };

    test("scaffold module writes the template with the id and contract 5", async () => {
      const folder = await moduleFolder();
      expect(readdirSync(folder).sort()).toEqual(["CHANGELOG.md", "CONTRACT.md", "package.json", "sdk.d.ts", "src", "ui.plugin.json"]);
      const manifest = JSON.parse(readFileSync(join(folder, "ui.plugin.json"), "utf8"));
      expect(manifest).toMatchObject({ id: "mod", contract: 5, entries: [{ id: "mod.panel", kind: "module", entry: "module.js", requires: { scope: [] } }] });
      expect(existsSync(join(folder, "src", "index.tsx"))).toBe(true);
    });

    test("scaffold composer writes a chat.composer module of contract 6 that replaces the built-in box", async () => {
      await call("ui_plugin_write", { op: "scaffold", plugin_id: "box", name: "Box", workspace: space, template: "composer" });
      const folder = join(space, "box");
      const manifest = JSON.parse(readFileSync(join(folder, "ui.plugin.json"), "utf8"));
      expect(manifest).toMatchObject({ id: "box", contract: 6, entries: [{ id: "box.panel", slot: "chat.composer", kind: "module", replaces: "app/composer", requires: { contract: 6, scope: [] } }] });
      expect(readFileSync(join(folder, "src", "index.tsx"), "utf8")).toContain("api.composer");
      expect(await answer("ui_plugin_read", { op: "validate", folder })).toMatchObject({ ok: true, has_module: true });
    });

    test("validate runs the build in the folder and is ok with has_module", async () => {
      const folder = await moduleFolder();
      expect(await answer("ui_plugin_read", { op: "validate", folder })).toMatchObject({ ok: true, problems: [], has_module: true });
      expect(built).toHaveLength(1);
      expect(built[0]).toMatchObject({ command: "bun", cwd: folder, args: [expect.stringContaining("BuildCli"), folder] });
      expect(existsSync(join(folder, "module.js"))).toBe(true);
    });

    test("build and typecheck problems come back as sentences", async () => {
      const folder = await moduleFolder();
      fakeRun = () => ({
        status: "done",
        code: 1,
        output: "noise\nproblem: src/index.tsx:3 Could not resolve \"nope\"\nproblem: typecheck src/index.tsx(5,1): error TS2322: bad type\n",
      });
      const result = await answer("ui_plugin_read", { op: "validate", folder });
      expect(result.ok).toBe(false);
      expect(result.problems.slice(0, 2)).toEqual(['src/index.tsx:3 Could not resolve "nope"', "typecheck src/index.tsx(5,1): error TS2322: bad type"]);
    });

    test.each([
      ["bun is missing", { status: "missing" } as UiToolRunResult, "needs Bun|built with Bun"],
      ["the build times out", { status: "timeout" } as UiToolRunResult, "did not finish"],
    ])("when %s the answer is one problem, not a crash", async (_name, run, message) => {
      const folder = await moduleFolder();
      fakeRun = () => run;
      const result = await answer("ui_plugin_read", { op: "validate", folder });
      expect(result.ok).toBe(false);
      expect(result.problems[0]).toMatch(new RegExp(message));
    });

    test("an installed module is listed with has_module and install copies module.js", async () => {
      const folder = await moduleFolder();
      await call("ui_plugin_read", { op: "validate", folder });
      expect(await answer("ui_plugin_write", { op: "install", folder, status: "active" })).toMatchObject({ application: "applied" });
      expect(readFileSync(join(live, "mod", "module.js"), "utf8")).toContain("export default");
      expect((await answer("ui_plugin_read", { op: "list" })).items.find((item: { id: string }) => item.id === "mod")?.has_module).toBe(true);
    });
  });
});

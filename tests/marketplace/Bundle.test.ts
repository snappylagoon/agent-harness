import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";

import { BundleRefused, bundleContents, readBundle } from "@agent-harness/plugin-marketplace";
import { bundle, cleanTemp, put, temp } from "./Support";

// Plugin bundles (docs/MARKETPLACE.md, S5): the manifest, what loads, what is named and left out, what a person is told before trusting one.

afterEach(cleanTemp);

describe("a bundle's manifest", () => {
  test.each<[what: string, set: (root: string) => void, why: string]>([
    ["is missing", () => undefined, "this folder is not a bundle"],
    ["is not JSON", (root) => put(root, ".claude-plugin/plugin.json", "{nope"), "not valid JSON"],
    ["has a name that is not lowercase words", (root) => put(root, ".claude-plugin/plugin.json", '{"name":"My_Bundle"}'), "a lowercase name"],
    ["lists agents outside the bundle", (root) => put(root, ".claude-plugin/plugin.json", '{"name":"ok","agents":"../elsewhere"}'), "is not a folder inside the bundle"],
    ["names a folder outside the bundle", (root) => put(root, ".claude-plugin/plugin.json", '{"name":"ok","skills":"../elsewhere"}'), "is not a folder inside the bundle"],
    ["names an absolute folder", (root) => put(root, ".claude-plugin/plugin.json", `{"name":"ok","commands":${JSON.stringify(process.cwd())}}`), "is not a folder inside the bundle"],
  ])("a manifest that %s is refused, naming the file", (_what, set, why) => {
    const root = temp();
    set(root);
    let raised: unknown;
    try {
      readBundle(root);
    } catch (error) {
      raised = error;
    }
    expect(raised).toBeInstanceOf(BundleRefused);
    expect((raised as BundleRefused).message).toContain(why);
    expect((raised as BundleRefused).path).toContain("plugin.json");
  });
});

describe("reading a bundle", () => {
  test("loads its skills and its commands (named bundle:command, a folder is a namespace) from the default folders", () => {
    const root = bundle(temp(), { name: "demo", version: "1.2.0", skills: { greet: "Say hello." }, commands: { review: "Review $ARGUMENTS" }, files: { "commands/git/status.md": "---\ndescription: s\n---\nShow status" } });
    const read = readBundle(root);
    expect(read.manifest).toMatchObject({ name: "demo", version: "1.2.0" });
    expect(read.skills.map((skill) => skill.name)).toEqual(["greet"]);
    expect(read.commands.map((command) => command.name).sort()).toEqual(["demo:git:status", "demo:review"]);
    expect(read.warnings).toEqual([]);
  });

  test("loads the folders the manifest names instead", () => {
    const root = bundle(temp(), { name: "demo", manifest: { skills: ["custom/skills"] }, files: { "custom/skills/one/SKILL.md": "---\ndescription: d\n---\nbody", "skills/ignored/SKILL.md": "---\ndescription: d\n---\nbody" } });
    expect(readBundle(root).skills.map((skill) => skill.name)).toEqual(["one"]);
  });

  test.each<[what: string, spec: Parameters<typeof bundle>[1], named: string]>([
    ["agents in the manifest that is not a path", { name: "demo", manifest: { agents: { a: 1 } } }, '"agents" is not loaded'],
    ["an agent file that is not a .agent.yaml", { name: "demo", files: { "agents/old.md": "# agent" } }, "an agent here is a .agent.yaml file"],
    ["hooks in the manifest", { name: "demo", manifest: { hooks: {} } }, '"hooks" is not loaded'],
    ["a command file that does not load", { name: "demo", files: { "commands/bad.md": "---\nname: Bad Name\n---\ntext" } }, "bad.md"],
  ])("names %s and carries on", (_what, spec, named) => {
    const read = readBundle(bundle(temp(), { ...spec, skills: { ok: "fine" } }));
    expect(read.warnings.map((warning) => warning.message).join("\n")).toContain(named);
    expect(read.skills.map((skill) => skill.name)).toEqual(["ok"]);
  });
});

describe("what a bundle ships, for the person who trusts it", () => {
  test("counts skills and commands and lists code files", () => {
    const root = bundle(temp(), { name: "demo", skills: { a: "x" }, commands: { b: "y" }, files: { "skills/a/scripts/run.sh": "echo", "skills/a/notes.md": "text", "bin/tool": "bin", "hooks/hooks.json": "{}" } });
    const contents = bundleContents(root);
    expect(contents).toMatchObject({ name: "demo", skills: 1, commands: 1, hooks: true, mcp: false, agents: [] });
    expect(contents.scripts).toEqual(["bin/tool", "skills/a/scripts/run.sh"]);
  });

  test("a bundle of prose alone ships no scripts", () => {
    expect(bundleContents(bundle(temp(), { name: "demo", skills: { a: "x" }, commands: { b: "y" } })).scripts).toEqual([]);
  });
});

test("a folder of bundles and a bundle folder are both found", async () => {
  const { bundleFolders } = await import("@agent-harness/plugin-marketplace");
  const parent = temp();
  bundle(join(parent, "one"), { name: "one" });
  bundle(join(parent, "two"), { name: "two" });
  put(parent, "not-a-bundle/readme.md", "x");
  expect(bundleFolders(parent).map((folder) => folder.slice(parent.length + 1))).toEqual(["one", "two"]);
  expect(bundleFolders(join(parent, "one"))).toHaveLength(1);
});

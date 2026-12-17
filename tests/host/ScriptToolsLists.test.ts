import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { mergeScriptTools, scriptToolsOf } from "@agent-harness/host/methods/Commands";

// `tools.list` and `skills.list` show the script tools with their scope and skill link; a change reaches the bus as one `script_tools.changed` (docs/SCRIPT_TOOLS.md).

const ann = AiCallerSchema.parse({ id: "ann" });
let host: IHost;
let dir = "";

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "stl-lists-"));
  host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "script-tools", module: "@agent-harness/plugin-script-tools/Tools", options: { userDir: join(dir, "tools"), trustFile: join(dir, "trust.json"), projectRoot: null } },
      { id: "authored", module: "@agent-harness/plugin-skills/Authored", options: { directory: join(dir, "skills") } },
    ] as never,
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
});
afterEach(async () => {
  await host.dispose();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a file the OS still holds
  }
});

const write = (input: Record<string, unknown>): Promise<unknown> => host.kernel.root.tools.get("tool_write")!.handler(input, {} as never) as Promise<unknown>;
const manifest = { description: "Says hi", interpreter: "bash", args_schema: { type: "object", properties: {}, additionalProperties: false }, permissions: { access: "read", network: false } };
const create = (name: string, skill?: Record<string, unknown>): Promise<unknown> => write({ op: "create", name, scope: "user", manifest, source: "echo hi\n", ...(skill === undefined ? {} : { skill }) });

test("tools.list: a script tool carries its scope and skill, a disabled one is off, others carry null", async () => {
  await create("say-hi", { name: "greeter", description: "Greets.", body: "Say hi." });
  await create("plain");
  await write({ op: "disable", name: "plain", scope: "user" });
  const { items } = await host.listTools({ caller: ann });
  const row = (name: string) => items.find((item) => item.name === name);
  expect(row("script___say-hi")).toMatchObject({ scope: "user", linkedSkill: "greeter", plugin: "script-tools", server: null, enabled: true, access: "read", description: "Says hi" });
  expect(row("script___say-hi")!.groups).toContain("topic:scripts");
  expect(row("script___plain")).toMatchObject({ scope: "user", linkedSkill: null, enabled: false });
  expect(row("tool_write")).toMatchObject({ scope: null, linkedSkill: null });
});

test("skills.list: the linked skill names its tools and scope, another skill none", async () => {
  await create("say-hi", { name: "greeter", description: "Greets.", body: "Say hi." });
  await host.putSkill({ name: "plain", skillMd: "---\nname: plain\ndescription: x\n---\nNothing.\n", files: {} });
  const { items } = await host.listSkills({ caller: ann });
  expect(items.find((item) => item.name === "greeter")).toMatchObject({ scope: "user", linkedTools: ["say-hi"] });
  expect(items.find((item) => item.name === "plain")).toMatchObject({ scope: null, linkedTools: [] });
});

test("a burst of script tool changes in one tick is one bus event, named by the last tool change", async () => {
  const root = host.kernel.root as unknown as { emit(name: string, change: unknown): void };
  const head = (await host.readEvents({ caller: ann, types: [EventType.ScriptToolsChanged] })).head;
  root.emit("script-tools/changed", { op: "create", name: "a", scope: "user" });
  root.emit("script-tools/changed", { op: "update", name: "b", scope: "project" });
  const deadline = Date.now() + 5000;
  let events: readonly { data: Record<string, unknown> }[] = [];
  while (events.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    events = (await host.readEvents({ caller: ann, types: [EventType.ScriptToolsChanged], after: head })).events;
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  events = (await host.readEvents({ caller: ann, types: [EventType.ScriptToolsChanged], after: head })).events;
  expect(events).toHaveLength(1);
  expect(events[0]!.data).toMatchObject({ name: "b", scope: "project", op: "update" });
});

// The settings screens have no session: the script tools of every project the caller can list are listed next to the user ones.
const row = (name: string, scope: "user" | "project", description = "") => ({ name, description, access: "read" as const, scope, skill: null, state: "active" });

test.each([
  ["a project row beats a user row of the same name", [[row("a", "user")], [row("a", "project")]], [["a", "project"]]],
  ["the earlier project keeps a name", [[row("a", "project", "first")], [row("a", "project", "second")]], [["a", "project"]]],
  ["rows of all lists are kept and sorted by name", [[row("z", "user")], [row("b", "project")], [row("a", "user")]], [["a", "user"], ["b", "project"], ["z", "user"]]],
])("mergeScriptTools: %s", (_label, lists, expected) => {
  expect(mergeScriptTools(lists).map((one) => [one.name, one.scope])).toEqual(expected);
});

test("scriptToolsOf: no session lists the user scope and every project folder; a session lists its own root", async () => {
  const asked: (string | null)[] = [];
  const service = {
    list: async (root: string | null) => {
      asked.push(root);
      return root === null ? [row("mine", "user")] : [row("mine", "user"), row(`in-${root}`, "project")];
    },
    projectRootOf: () => "/p/one",
  };
  const host = { kernel: { root: { get: () => service } }, listProjects: async () => [{ rootPath: "/p/one" }, { rootPath: "/p/two" }] } as never;
  expect((await scriptToolsOf(host, null, ann)).map((one) => one.name)).toEqual(["in-/p/one", "in-/p/two", "mine"]);
  expect(asked).toEqual([null, "/p/one", "/p/two"]);
  asked.length = 0;
  expect((await scriptToolsOf(host, "s-1", ann)).map((one) => one.name)).toEqual(["mine", "in-/p/one"]);
  expect(asked).toEqual(["/p/one"]);
  expect(await scriptToolsOf({ kernel: { root: { get: () => undefined } } } as never, null, ann)).toEqual([]);
});

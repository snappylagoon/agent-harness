import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { quietChat } from "./QuietChat";


const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

type Opened = { readonly host: IHost; readonly folder: string };

async function open(options: Partial<HostOptions> & { readonly folder?: boolean } = {}): Promise<Opened> {
  const { folder: withFolder = true, ...rest } = options;
  const dir = mkdtempSync(join(tmpdir(), "host-user-prompts-"));
  dirs.push(dir);
  const folder = join(dir, "user-prompts");
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "commands-sessions", module: "@agent-harness/plugin-commands/Sessions" },
      { id: "user-prompts-examples", module: "@agent-harness/plugin-prompts/UserExamples" },
      { id: "user-prompts-directory", module: "@agent-harness/plugin-prompts/UserDirectory", options: { create: true } },
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: new ScriptedGenerator(answer("done")), commit })),
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
    embedding: "none",
    ...(withFolder ? { userPromptsDir: folder } : {}),
    ...rest,
  });
  hosts.push(host);
  await quietChat(host);
  return { host, folder };
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {}
  }
});

const GREET = '---\nname: greet\ndescription: Greet someone\narguments:\n  - { name: who, description: the person, required: true }\nargument-hint: "[who]"\n---\nSay hello to $who.';
const as = { caller: ann };
const refusal = async (work: Promise<unknown> | (() => unknown)): Promise<{ code?: string; message?: string }> => {
  try {
    await (typeof work === "function" ? work() : work);
    return {};
  } catch (error) {
    return error as { code?: string; message?: string };
  }
};
const filesOf = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder) : []);

describe("user_prompts.save", () => {
  test("a new user prompt is written as written, listed with can_edit at once, and is never listed as a slash command", async () => {
    const { host, folder } = await open();
    const saved = await host.saveUserPrompt({ ...as, text: GREET });
    expect(readFileSync(join(folder, "greet.md"), "utf8")).toBe(GREET);
    expect(filesOf(folder)).toEqual(["greet.md"]);
    expect(saved).toMatchObject({ name: "greet", origin: "user", canEdit: true, enabled: true, template: "Say hello to $who.", fileText: GREET, argumentHint: "[who]" });
    expect(saved.arguments).toEqual([{ name: "who", description: "the person", required: true, type: "string" }]);
    expect((await host.listUserPrompts(as)).items.find((one) => one.name === "greet")).toMatchObject({ canEdit: true });
    expect((await host.listCommands(as)).items.some((one) => one.name === "greet")).toBe(false);
  });

  test("an update by id changes the text, and a changed name renames the file", async () => {
    const { host, folder } = await open();
    const first = await host.saveUserPrompt({ ...as, text: GREET });
    const edited = GREET.replace("Say hello", "Say hi");
    expect(await host.saveUserPrompt({ ...as, promptId: first.id, text: edited })).toMatchObject({ name: "greet", template: "Say hi to $who." });
    expect(readFileSync(join(folder, "greet.md"), "utf8")).toBe(edited);
    const renamed = await host.saveUserPrompt({ ...as, promptId: first.id, text: edited.replace("name: greet", "name: salute") });
    expect(renamed.name).toBe("salute");
    expect(filesOf(folder)).toEqual(["salute.md"]);
    expect((await host.listUserPrompts(as)).items.some((one) => one.name === "greet")).toBe(false);
  });

  test("a file without `name` keeps the name of its file on update, but a new prompt needs one", async () => {
    const { host, folder } = await open();
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "plain.md"), "Just do it.");
    (host.kernel.root.get("userPromptsFiles" as never) as unknown as { refresh(): void }).refresh();
    const listed = (await host.listUserPrompts(as)).items.find((one) => one.name === "plain");
    expect(listed).toMatchObject({ canEdit: true });
    expect(await host.saveUserPrompt({ ...as, promptId: listed!.id, text: "Do it twice." })).toMatchObject({ name: "plain", template: "Do it twice." });
    expect((await refusal(host.saveUserPrompt({ ...as, text: "Do it." }))).code).toBe("user_prompt_invalid");
  });

  test.each([
    ["a name a user prompt has", "---\nname: greet\n---\nAgain."],
    ["a name a shipped example has", "---\nname: review\n---\nAgain."],
  ])("a new prompt with %s is user_prompt_exists and writes nothing", async (_what, text) => {
    const { host, folder } = await open();
    await host.saveUserPrompt({ ...as, text: GREET });
    const got = await refusal(host.saveUserPrompt({ ...as, text }));
    expect(got.code).toBe("user_prompt_exists");
    expect(filesOf(folder)).toEqual(["greet.md"]);
  });

  test.each([
    ["an empty body", "---\nname: x\n---\n   "],
    ["a bad name", "---\nname: Bad Name\n---\nbody"],
    ["a namespaced name", "---\nname: git:status\n---\nbody"],
    ["override: true", "---\nname: x\noverride: true\n---\nbody"],
    ["confirm: true", "---\nname: x\nconfirm: true\n---\nbody"],
    ["a model", "---\nname: x\nmodel: gpt\n---\nbody"],
    ["allowed-tools", "---\nname: x\nallowed-tools: [Bash]\n---\nbody"],
    ["a bad argument type", "---\nname: x\narguments:\n  - { name: a, type: text }\n---\nbody"],
    ["an enum without choices", "---\nname: x\narguments:\n  - { name: a, type: enum }\n---\nbody"],
    ["front matter that is not YAML", "---\nname: [broken\n---\nbody"],
    ["no name", "just a body"],
  ])("%s is user_prompt_invalid with a message, and nothing is written", async (_what, text) => {
    const { host, folder } = await open();
    const got = await refusal(host.saveUserPrompt({ ...as, text }));
    expect(got.code).toBe("user_prompt_invalid");
    expect((got.message ?? "").length).toBeGreaterThan(10);
    expect(filesOf(folder)).toEqual([]);
  });

  test("a host with no user prompts folder refuses every write with user_prompts_not_configured", async () => {
    const { host } = await open({ folder: false });
    expect(host.userPromptsDir).toBeNull();
    expect((await refusal(host.saveUserPrompt({ ...as, text: GREET }))).code).toBe("user_prompts_not_configured");
    expect((await refusal(() => host.deleteUserPrompt("greet"))).code).toBe("user_prompts_not_configured");
    expect((await refusal(host.importUserPrompt({ ...as, text: GREET, save: true }))).code).toBe("user_prompts_not_configured");
  });
});

describe("read-only shipped prompts", () => {
  test("a shipped example can be read and exported, not changed or removed", async () => {
    const { host } = await open();
    const items = (await host.listUserPrompts(as)).items;
    expect(items.filter((one) => one.canEdit)).toEqual([]);
    const review = await host.getUserPrompt({ ...as, promptId: "review" });
    expect(review).toMatchObject({ canEdit: false, origin: "shipped" });
    expect(review.template.length).toBeGreaterThan(0);
    expect((await refusal(host.saveUserPrompt({ ...as, promptId: "review", text: GREET }))).code).toBe("user_prompt_read_only");
    expect((await refusal(() => host.deleteUserPrompt("review"))).code).toBe("user_prompt_read_only");
    expect((await refusal(host.getUserPrompt({ ...as, promptId: "nope" }))).code).toBe("user_prompt_not_found");
    expect((await refusal(host.saveUserPrompt({ ...as, promptId: "nope", text: GREET }))).code).toBe("user_prompt_not_found");
  });
});

describe("user_prompts.delete", () => {
  test("removes the file, and the prompt is gone from the list at once", async () => {
    const { host, folder } = await open();
    const saved = await host.saveUserPrompt({ ...as, text: GREET });
    expect(host.deleteUserPrompt(saved.id)).toEqual({});
    expect(filesOf(folder)).toEqual([]);
    expect((await host.listUserPrompts(as)).items.some((one) => one.name === "greet")).toBe(false);
  });
});

describe("user_prompts.import and user_prompts.export", () => {
  test("a preview writes nothing, and save: true writes the prompt", async () => {
    const { host, folder } = await open();
    const preview = await host.importUserPrompt({ ...as, text: GREET });
    expect(preview).toMatchObject({ valid: true, errors: [], exists: false, saved: null, preview: { name: "greet", description: "Greet someone", template: "Say hello to $who.", argumentHint: "[who]", fileText: GREET } });
    expect(filesOf(folder)).toEqual([]);
    const saved = await host.importUserPrompt({ ...as, text: GREET, save: true });
    expect(saved).toMatchObject({ valid: true, exists: false, saved: { name: "greet", canEdit: true } });
    expect(filesOf(folder)).toEqual(["greet.md"]);
    expect(await host.importUserPrompt({ ...as, text: GREET })).toMatchObject({ valid: true, exists: true });
    expect((await refusal(host.importUserPrompt({ ...as, text: GREET, save: true }))).code).toBe("user_prompt_exists");
  });

  test("a text that does not read is valid: false with why, even with save: true", async () => {
    const { host, folder } = await open();
    const got = await host.importUserPrompt({ ...as, text: "---\nname: x\noverride: true\n---\nbody", save: true });
    expect(got).toMatchObject({ valid: false, preview: null, saved: null, exists: false });
    expect(got.errors[0]?.message).toContain("override");
    expect(filesOf(folder)).toEqual([]);
  });

  test.each([
    ["a prompt of the user's folder", GREET, "greet"],
    ["a shipped example of the program", null, "review"],
  ])("the export of %s imports as the same prompt", async (_what, text, name) => {
    const { host } = await open();
    if (text !== null) {
      await host.saveUserPrompt({ ...as, text });
    }
    const out = host.exportUserPrompt(name);
    expect(out.fileName).toBe(`${name}.md`);
    const back = await host.importUserPrompt({ ...as, text: out.text });
    const source = await host.getUserPrompt({ ...as, promptId: name });
    expect(back).toMatchObject({ valid: true, exists: true, preview: { name, template: source.template, description: source.description } });
    expect(back.preview?.arguments).toEqual(source.arguments);
  });
});

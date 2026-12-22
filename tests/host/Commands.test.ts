import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent, HookEvent } from "@agent-harness/agent";
import type { HookPayload } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import type { IAccessPolicy } from "@agent-harness/sessions/Access";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { quietChat } from "./QuietChat";
import { FILES } from "../support/FileTools";


const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const root = AiCallerSchema.parse({ id: "root" });
const dirs: string[] = [];
const hosts: IHost[] = [];

const policy: IAccessPolicy = (() => {
  const owner = new OwnerOnly();
  return {
    canView: (c, s) => owner.canView(c, s),
    canRun: (c, s) => owner.canRun(c, s),
    canAdmin: (c, s) => owner.canAdmin(c, s),
    canSearchMemory: () => true,
    canSearchHistory: () => true,
    canReadFull: () => true,
    canConfigureTypes: (c) => c.id === "root" || c.id === "quiet-chat",
    visibility: (c) => owner.visibility(c),
  };
})();

const DOMAINS = ["Sessions", "Turns", "Memory", "Files", "Models", "Debug", "Client"];
const SECRET = "SECRET-TOKEN-4711";

type Opened = { readonly host: IHost; readonly dir: string; readonly prompts: string; readonly workspaces: string; readonly model: ScriptedGenerator };

async function open(model: ScriptedGenerator = new ScriptedGenerator(answer("done")), options: HostOptions = {}): Promise<Opened> {
  const dir = mkdtempSync(join(tmpdir(), "host-commands-"));
  dirs.push(dir);
  const prompts = join(dir, "user-prompts");
  const workspaces = join(dir, "workspaces");
  mkdirSync(prompts);
  writeFileSync(join(prompts, "review.md"), "---\ndescription: Review it\narguments:\n  - name: focus\n    description: where\n---\nReview the changes. $focus");
  const slash = dir.replaceAll("\\", "/");
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { workspaces, tools: [...FILES] } },
      { id: "browser-tools", module: "@agent-harness/plugin-browser-tools/Tools" },
      ...DOMAINS.map((name) => ({ id: `commands-${name.toLowerCase()}`, module: `@agent-harness/plugin-commands/${name}` })),
      { id: "user-prompts-directory", module: "@agent-harness/plugin-prompts/UserDirectory", options: { directory: prompts, workspace: true, apiKey: SECRET } },
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: model, commit })),
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false },
    access: policy,
    ...options,
  });
  hosts.push(host);
  await quietChat(host);
  return { host, dir, prompts, workspaces, model };
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {}
  }
});

const sessionOf = async (host: IHost, caller = ann) => (await host.createSession({ caller })).session.id;
const failure = async (work: Promise<unknown>): Promise<{ code?: string; detail?: Record<string, unknown> | null; message?: string }> =>
  await work.then(
    () => ({}),
    (error: { code?: string; detail?: Record<string, unknown> | null; message?: string }) => ({ code: error.code, detail: error.detail, message: error.message }),
  );
const typeSettings = (host: IHost, config: object) => host.updateSessionTypeSettings({ caller: root, code: "chat", config: config as never });
const userTextOf = async (host: IHost, sessionId: string, turnId: string): Promise<string> => {
  const stop = Date.now() + 20_000;
  for (;;) {
    const got = await host.getTurn({ caller: ann, sessionId, turnId });
    if (!["pending", "running"].includes(got.turn.state)) {
      return JSON.stringify(got.messages.find((stored) => stored.message.role.value === "user")?.message.content);
    }
    if (Date.now() > stop) {
      throw new Error("STALE: the turn did not end");
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

describe("commands.list and user_prompts.list are disjoint", () => {
  test("commands.list contains only action and client commands; user_prompts.list holds prompt templates", async () => {
    const { host } = await open();
    const { items: commands } = await host.listCommands({ caller: ann });
    const byName = new Map(commands.map((item) => [item.name, item]));
    expect(byName.get("rename")).toMatchObject({ kind: "action", origin: "builtin", plugin: "commands-sessions", enabled: true, allowed: true, requires: "admin", confirm: false });
    expect(byName.get("delete")).toMatchObject({ confirm: true });
    expect(byName.get("queue")).toMatchObject({ kind: "client", clientAction: "open_queue" });
    expect(byName.has("review")).toBe(false);
    expect(commands.every((item) => item.kind === "action" || item.kind === "client")).toBe(true);

    const { items: prompts } = await host.listUserPrompts({ caller: ann });
    expect(prompts.find((item) => item.name === "review")).toMatchObject({ origin: "user", plugin: "user-prompts-directory", argumentHint: "[focus]" });
  });

  test("with a session: what is off there and why, and what the caller may not run", async () => {
    const { host } = await open();
    await typeSettings(host, { commands: { disabled: ["delete", "git:*"] } });
    const sessionId = await sessionOf(host);
    const { items } = await host.listCommands({ caller: ann, sessionId, holds: (requires) => requires !== "admin" });
    const byName = new Map(items.map((item) => [item.name, item]));
    expect(byName.get("delete")).toMatchObject({ enabled: false, disabledReason: "disabled" });
    expect(byName.get("rename")).toMatchObject({ enabled: true, allowed: false });
    expect(byName.get("stop")).toMatchObject({ enabled: true, allowed: true });
  });

  test("a session of someone else is not found", async () => {
    const { host } = await open();
    const sessionId = await sessionOf(host);
    expect((await failure(host.listCommands({ caller: bob, sessionId }))).code).toBe("session_not_found");
    expect((await failure(host.listUserPrompts({ caller: bob, sessionId }))).code).toBe("session_not_found");
  });
});

describe("commands.run", () => {
  test("an action runs with the caller's rights: /rename titles the session", async () => {
    const { host } = await open();
    const sessionId = await sessionOf(host);
    const out = await host.runCommand({ caller: ann, sessionId, command: "/rename", arguments: "Quarterly review" });
    expect(out).toMatchObject({ kind: "action", command: "rename", ok: true, effects: ["session.title"] });
    expect((await host.getSession({ caller: ann, sessionId })).session.title).toBe("Quarterly review");
  });

  test("a client command is handed back, with its arguments", async () => {
    const { host } = await open();
    const out = await host.runCommand({ caller: ann, sessionId: await sessionOf(host), command: "theme", arguments: "dark" });
    expect(out).toMatchObject({ kind: "client", clientAction: "set_theme", arguments: { mode: "dark" } });
  });

  test("each refusal has its code, and a user prompt name is not runnable as a command", async () => {
    const { host } = await open();
    const sessionId = await sessionOf(host);
    const run = (command: string, args = "", more: object = {}) => failure(host.runCommand({ caller: ann, sessionId, command, arguments: args, ...more }));
    expect(await run("review")).toMatchObject({ code: "command_not_found" });
    const unknown = await run("renmae");
    expect(unknown).toMatchObject({ code: "command_not_found", detail: { suggestions: ["rename"] } });
    const invalid = await run("limits", "cows 3");
    expect(invalid).toMatchObject({ code: "command_invalid_arguments", detail: { hint: "steps <n|off>", problems: [{ kind: "not_a_choice" }] } });
    expect((await run("delete")).code).toBe("command_needs_confirmation");
    expect((await run("rename", "x", { holds: () => false })).code).toBe("command_forbidden");
    expect((await failure(host.runCommand({ caller: bob, sessionId, command: "rename", arguments: "x" }))).code).toBe("session_not_found");
  });

  test("a command that asks for confirmation runs when the request says confirmed", async () => {
    const { host } = await open();
    const sessionId = await sessionOf(host);
    expect(await host.runCommand({ caller: ann, sessionId, command: "archive", confirmed: true })).toMatchObject({ ok: true });
    expect((await host.getSession({ caller: ann, sessionId })).session.state).toBe("closed");
  });

  test("a command run is recorded in the provenance as a command of the plugin that registered it", async () => {
    const { host } = await open();
    const seen: { registry: string; id: string; plugin: string | null }[] = [];
    host.kernel.root.on("provenance/recorded", (record) => void seen.push(record));
    await host.runCommand({ caller: ann, sessionId: await sessionOf(host), command: "rename", arguments: "x" });
    expect(seen).toMatchObject([{ registry: "commands", id: "rename", plugin: "commands-sessions" }]);
  });
});

describe("user prompt pill expansion (expand_mentions & typed references)", () => {
  test.each([
    ["a !prompt mention appends its sourced prompt block", "!review src/a.ts", true, "Review the changes. src/a.ts"],
    ["off by default: !prompt is literal text when expandMentions is unset", "!review src/a.ts", false, "!review src/a.ts"],
    ["a slash /review is always literal text on turns.start", "/review src/a.ts", true, "/review src/a.ts"],
    ["an unknown !name stays literal", "!nothing here", true, "!nothing here"],
  ])("%s", async (_what, message, expandMentions, expected) => {
    const { host } = await open();
    const sessionId = await sessionOf(host);
    const out = await host.startTurn({ caller: ann, sessionId, message, ...(expandMentions ? { expandMentions } : {}) });
    const stored = await userTextOf(host, sessionId, out.turn!.id);
    expect(stored).toContain(expected);
  });

  test("the expansion is recorded with user_prompt_expansion hook (kind prompt, argument_keys only) and persisted in message.references", async () => {
    const seen: HookPayload[] = [];
    const { host } = await open(undefined, { hooks: [{ id: "see", event: HookEvent.UserPromptExpansion, handler: (payload: HookPayload) => void seen.push(payload) }] });
    const sessionId = await sessionOf(host);
    const started = await host.startTurn({
      caller: ann,
      sessionId,
      message: "!review secret-path",
      expandMentions: true,
      references: [{ kind: "prompt", id: "review", label: "review" }, { kind: "file", id: "/work/a.ts", label: "a.ts" }],
    });
    await userTextOf(host, sessionId, started.turn!.id);
    await host.drain();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toMatchObject({ name: "review", kind: "prompt", source: "user_prompts", argument_keys: ["focus"] });
    expect(JSON.stringify(seen)).not.toContain("secret-path");
    const got = await host.getTurn({ caller: ann, sessionId, turnId: started.turn!.id });
    const userMsg = got.messages.find((one) => one.message.role.value === "user")!.message;
    expect(userMsg.references).toEqual([
      { kind: "prompt", id: "review", label: "review" },
      { kind: "file", id: "/work/a.ts", label: "a.ts" },
    ]);
  });
});

describe("commands and userPrompts settings and widening rules", () => {
  test("enabled is a list of names or patterns: what it does not match is off", async () => {
    const { host } = await open();
    await typeSettings(host, { commands: { enabled: ["re*", "stop"] } });
    const { items } = await host.listCommands({ caller: ann, sessionId: await sessionOf(host) });
    expect(items.filter((item) => item.enabled).map((item) => item.name).sort()).toEqual(["reasoning", "regenerate", "remember", "rename", "restore", "resume", "retry", "stop"]);
  });

  test.each([
    ["enabling what the type disabled", { commands: { enabled: ["rename"] } }, true],
    ["dropping what the type disabled from disabled", { commands: { disabled: [] } }, true],
    ["turning on workspace prompts the type did not allow", { userPrompts: { workspace: true } }, true],
    ["disabling more", { commands: { disabled: ["rename", "stop"] } }, false],
    ["an enabled list inside what the type allows", { commands: { enabled: ["stop"] } }, false],
  ])("a session may not widen: %s", async (_what, config, refused) => {
    const { host } = await open();
    await typeSettings(host, { commands: { disabled: ["rename"], enabled: ["rename", "stop", "queue"] } });
    const sessionId = await sessionOf(host);
    const out = await failure(host.updateSessionSettings({ caller: ann, sessionId, config: config as never }));
    expect(out.code).toBe(refused ? "session_settings_forbidden" : undefined);
  });

  test("workspace prompts in <working folder>/.prompts are off by default and active when userPrompts.workspace is true", async () => {
    const { host, workspaces } = await open();
    const sessionId = await sessionOf(host);
    const folder = join(workspaces, sessionId, ".prompts");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "triage.md"), "Triage the issues");
    expect((await host.listUserPrompts({ caller: ann, sessionId })).items.find((item) => item.name === "triage")).toBeUndefined();
    await typeSettings(host, { userPrompts: { workspace: true } });
    expect((await host.listUserPrompts({ caller: ann, sessionId })).items.find((item) => item.name === "triage")).toMatchObject({ origin: "workspace", enabled: true });
  });
});

describe("skills.list, tools.list and plugins.list", () => {
  test("tools and plugins lists work and never leak plugin options", async () => {
    const { host, workspaces } = await open();
    const sessionId = await sessionOf(host);
    const { items } = await host.listTools({ caller: ann, sessionId });
    expect(items.find((tool) => tool.name === "file_read")).toMatchObject({ access: "read", enabled: true, workspace: join(workspaces, sessionId) });
    const everything = JSON.stringify([host.listPlugins(), await host.listSkills({ caller: ann }), await host.listTools({ caller: ann, sessionId }), await host.listCommands({ caller: ann, sessionId }), await host.listUserPrompts({ caller: ann, sessionId })]);
    expect(everything).not.toContain(SECRET);
  });
});

describe("commands before session creation", () => {
  test("client commands use the same resolver without a session", async () => {
    const { host } = await open();
    expect(await host.runCommand({ caller: ann, command: "theme", arguments: "dark" })).toMatchObject({ kind: "client", clientAction: "set_theme", arguments: { mode: "dark" } });
  });
  test.each([
    ["theme", "purple", "command_invalid_arguments"],
    ["no-such-command", "", "command_not_found"],
    ["rename", "Example", "command_forbidden"],
  ])("/%s refuses safely without a session", async (command, args, code) => {
    const { host } = await open();
    const result = await failure(host.runCommand({ caller: ann, command, arguments: args }));
    expect(result.code).toBe(code);
  });
});

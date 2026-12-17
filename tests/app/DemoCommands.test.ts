import { describe, expect, test } from "bun:test";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { ToolGroupPrefix, ToolTopic } from "@agent-harness/core";

// The demo's commands and lists through the real client, every answer checked against the protocol (validate: true): what the composer's
// pickers and menus will read (docs/COMMANDS.md, "The demo backend"). The engine's own behaviour is tested in tests/host/Commands.test.ts.

const setup = async () => {
  const { client } = createDemoBackend({ validate: true });
  const sessionId = (await client.sessions.create({ title: "t" })).session.id;
  const failure = async (work: Promise<unknown>) =>
    await work.then(
      () => ({ code: undefined as string | undefined, details: undefined as Record<string, unknown> | null | undefined }),
      (error: { code: string; details?: Record<string, unknown> | null }) => ({ code: error.code, details: error.details }),
    );
  return { client, sessionId, failure };
};

describe("the demo lists", () => {
  test("commands: every kind and origin, the ones that are off say why, and a colliding file is listed beside the built-in", async () => {
    const { client, sessionId } = await setup();
    const { items } = await client.commands.list({ sessionId });
    expect(new Set(items.map((item) => item.kind))).toEqual(new Set(["prompt", "action", "client"]));
    expect(new Set(items.map((item) => item.origin))).toEqual(new Set(["builtin", "plugin", "user", "workspace"]));
    expect(items.find((item) => item.name === "triage")).toMatchObject({ origin: "workspace", enabled: false, disabledReason: "workspace_off" });
    expect(items.filter((item) => item.name === "rename").map((item) => item.standing)).toEqual(["active", "colliding"]);
    expect(items.find((item) => item.name === "delete")).toMatchObject({ confirm: true });
    expect(items.find((item) => item.name === "git:status")).toMatchObject({ namespace: "git" });
  });

  test("/delegates is the client command open_delegates, and /agents and /agent are gone", async () => {
    const { client, sessionId } = await setup();
    const { items } = await client.commands.list({ sessionId });
    expect(items.find((item) => item.name === "delegates")).toMatchObject({ kind: "client", clientAction: "open_delegates" });
    expect(items.find((item) => item.name === "agents")).toBeUndefined();
    expect(items.find((item) => item.name === "agent")).toBeUndefined();
  });

  test.each([
    ["skills", async (client: Awaited<ReturnType<typeof setup>>["client"]) => (await client.skills.list({})).items.map((item) => item.name), ["pdf-report", "release-notes", "house-style", "code-review", "commit-message", "test-plan"]],
    ["tools", async (client: Awaited<ReturnType<typeof setup>>["client"]) => (await client.tools.list({})).items.slice(0, 2).map((item) => item.name), ["bash", "current_time"]],
    ["plugins", async (client: Awaited<ReturnType<typeof setup>>["client"]) => (await client.plugins.list({})).items.filter((item) => item.status === "failed").map((item) => item.id), ["ollama"]],
  ])("%s", async (_what, read, expected) => {
    const { client } = await setup();
    expect(await read(client)).toEqual(expected);
  });

  test("tools carry the ids of their groups", async () => {
    const { client } = await setup();
    const { items } = await client.tools.list({});
    expect(items.find((tool) => tool.name === "bash")?.groups).toEqual([`${ToolGroupPrefix.Topic}${ToolTopic.Shell}`]);
    expect(items.find((tool) => tool.name === "current_time")?.groups).toEqual([`${ToolGroupPrefix.Topic}${ToolTopic.Utilities}`]);
  });

  test("tools of a session show the working folder of the file tools", async () => {
    const { client, sessionId } = await setup();
    const { items } = await client.tools.list({ sessionId });
    expect(items.find((tool) => tool.name === "bash")?.workspace).toContain(sessionId);
    expect(items.find((tool) => tool.name === "current_time")?.workspace).toBeNull();
  });
});

describe("running a demo command", () => {
  test("an action does what it says: /rename titles the session", async () => {
    const { client, sessionId } = await setup();
    expect(await client.commands.run({ sessionId, command: "/rename", arguments: "A new title" })).toMatchObject({ kind: "action", ok: true, effects: ["session.title"] });
    expect((await client.sessions.get({ sessionId })).session.title).toBe("A new title");
  });

  test("a client command is handed back with its arguments", async () => {
    const { client, sessionId } = await setup();
    expect(await client.commands.run({ sessionId, command: "theme", arguments: "dark" })).toMatchObject({ kind: "client", clientAction: "set_theme", arguments: { mode: "dark" } });
  });

  test("a prompt command sends its expansion: a turn starts with it, and a running turn queues it", async () => {
    const { client, sessionId } = await setup();
    const first = await client.commands.run({ sessionId, command: "review", arguments: "src/a.ts" });
    expect(first).toMatchObject({ kind: "prompt", text: expect.stringContaining("src/a.ts"), queued: false });
    if (first.kind !== "prompt") {
      throw new Error("a prompt");
    }
    expect((await client.turns.get({ sessionId, turnId: first.turn!.id })).turn.state).toBeDefined();
    expect(await client.commands.run({ sessionId, command: "summarize", arguments: "" })).toMatchObject({ kind: "prompt", queued: true });
  });

  test.each([
    ["an unknown command gives suggestions", "renmae", "", false, "command_not_found"],
    ["a command that is off", "triage", "", false, "command_disabled"],
    ["a required argument missing", "steer", "", false, "command_invalid_arguments"],
    ["a command that asks for confirmation", "delete", "", false, "command_needs_confirmation"],
  ])("%s", async (_what, command, args, confirmed, code) => {
    const { client, sessionId, failure } = await setup();
    const out = await failure(client.commands.run({ sessionId, command, arguments: args, confirmed }));
    expect(out.code).toBe(code);
    if (code === "command_not_found") {
      expect(out.details).toMatchObject({ suggestions: ["rename"] });
    }
  });

  test("a confirmed command runs", async () => {
    const { client, sessionId } = await setup();
    expect(await client.commands.run({ sessionId, command: "archive", confirmed: true })).toMatchObject({ kind: "action", ok: true });
    expect((await client.sessions.get({ sessionId })).session.state).toBe("closed");
  });
});

// The on-demand commands and the skill mentions of phase 7 (docs/COMMANDS.md): the demo refuses as the engine does and answers in the engine's words.
describe("the demo's /compact, /export, /rename and $skill mentions", () => {
  type Client = Awaited<ReturnType<typeof setup>>["client"];
  const ended = async (client: Client, sessionId: string, text: string): Promise<string> => {
    const started = await client.turns.start({ sessionId, message: text });
    for await (const event of client.turns.follow({ sessionId, turnId: started.turn!.id })) {
      void event;
    }
    return started.turn!.id;
  };

  test.each<[command: string, args: string, message: RegExp]>([
    ["compact", "", /nothing to summarise/],
    ["rename", "", /no turn yet/],
  ])("/%s %j with no turn says what to do first, as a message", async (command, args, message) => {
    const { client, sessionId } = await setup();
    expect(await client.commands.run({ sessionId, command, arguments: args })).toMatchObject({ kind: "action", ok: false, message: expect.stringMatching(message) });
  });

  test("/compact answers the sizes once per new turn, and /rename with no title names the session by its first words", async () => {
    const { client, sessionId } = await setup();
    await ended(client, sessionId, "Plan a trip to Lisbon in spring please");
    expect(await client.commands.run({ sessionId, command: "compact" })).toMatchObject({ ok: true, message: expect.stringMatching(/^Compacted: .+ -> .+ tokens$/), effects: ["session.summary"] });
    expect(await client.commands.run({ sessionId, command: "compact" })).toMatchObject({ ok: false });
    expect(await client.commands.run({ sessionId, command: "rename" })).toMatchObject({ ok: true, message: 'Renamed to "Plan a trip to Lisbon in".' });
    expect((await client.sessions.get({ sessionId })).session).toMatchObject({ title: "Plan a trip to Lisbon in" });
  });

  test.each<[args: string, ending: RegExp]>([
    ["", /export-\d{4}-\d{2}-\d{2}-[0-9a-z]{8}\.md/],
    ["json", /\.json/],
    ["md notes", /notes\.md/],
    ["json my report", /my report\.json/],
  ])("/export %j says where the file went", async (args, ending) => {
    const { client, sessionId } = await setup();
    expect(await client.commands.run({ sessionId, command: "export", arguments: args })).toMatchObject({ ok: true, message: expect.stringMatching(ending), effects: ["workspace.file"] });
  });

  test("/export refuses a name with a folder part, in words", async () => {
    const { client, sessionId } = await setup();
    expect(await client.commands.run({ sessionId, command: "export", arguments: "../x" })).toMatchObject({ ok: false, message: expect.stringMatching(/plain file name/) });
  });

  test.each<[name: string, message: string, appended: string[]]>([
    ["a demo skill", "use $house-style", ["house-style"]],
    ["two skills, once each", "$release-notes $house-style $release-notes", ["release-notes", "house-style"]],
    ["a skill that needs an input stays a word", "$pdf-report", []],
    ["a number, an unknown name and the escape stay literal", "$5 $nope $$house-style", []],
  ])("a message with expand_commands: %s", async (_name, message, appended) => {
    const { client, sessionId } = await setup();
    const started = await client.turns.start({ sessionId, message, expandCommands: true });
    const turn = await client.turns.get({ sessionId, turnId: started.turn!.id });
    const user = turn.messages.find((stored) => (stored.message.role as unknown as string) === "user")!.message.content as unknown as { text: string; source?: { kind: string; name: string } }[];
    expect(user[0]!.text).toBe(message);
    expect(user.slice(1).map((part) => part.source)).toEqual(appended.map((name) => ({ kind: "skill", name })));
  });

  test("without expand_commands a mention is only text", async () => {
    const { client, sessionId } = await setup();
    const started = await client.turns.start({ sessionId, message: "use $house-style" });
    const turn = await client.turns.get({ sessionId, turnId: started.turn!.id });
    expect(JSON.stringify(turn.messages)).not.toContain("[Skill:");
  });
});

describe("the demo's browser profiles", () => {
  const put = { name: "Docs only", description: "d", mode: "allow_list" as const, patterns: [" Docs.Example.com ", "docs.example.com", "*.good.org"] };

  test("put, list, get and delete", async () => {
    const { client, failure } = await setup();
    const { profile } = await client.browserProfiles.put(put);
    expect(profile).toMatchObject({ id: "docs-only", name: "Docs only", mode: "allow_list", patterns: ["docs.example.com", "*.good.org"] });
    expect(profile.revision).toHaveLength(12);
    expect((await client.browserProfiles.list({})).items.map((item) => item.id)).toEqual(["docs-only"]);
    expect((await client.browserProfiles.get({ profileId: "docs-only" })).profile.name).toBe("Docs only");
    expect((await client.browserProfiles.get({ profileId: "Docs only" })).profile.id).toBe("docs-only");
    expect((await client.browserProfiles.put({ ...put, profileId: "docs-only", name: "Renamed" })).profile).toMatchObject({ id: "docs-only", name: "Renamed" });
    expect((await client.browserProfiles.delete({ profileId: "docs-only" })).removed).toBe(true);
    expect((await failure(client.browserProfiles.get({ profileId: "docs-only" }))).code).toBe("browser_profile_not_found");
    expect((await failure(client.browserProfiles.delete({ profileId: "docs-only" }))).code).toBe("browser_profile_not_found");
  });

  test.each([
    ["a name that is taken", { ...put, profileId: "other" }, "browser_profile_name_taken"],
    ["a pattern with a scheme", { ...put, name: "Other", patterns: ["https://a.com"] }, "browser_profile_invalid_pattern"],
  ])("refused: %s", async (_what, params, code) => {
    const { client, failure } = await setup();
    await client.browserProfiles.put(put);
    expect((await failure(client.browserProfiles.put(params))).code).toBe(code);
  });

  test("a caller without the operator scope is refused", async () => {
    const { client } = createDemoBackend({ validate: true, operator: false });
    const failure = await client.browserProfiles.put(put).then(() => undefined, (error: { code: string }) => error.code);
    expect(failure).toBe("forbidden_scope");
  });
});

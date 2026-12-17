import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent, HookEvent } from "@agent-harness/agent";
import type { HookPayload } from "@agent-harness/agent";
import { AiCallerSchema, ContextReferenceKind, SKILL_MENTION_LIMITS } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { SessionEventKind } from "@agent-harness/sessions";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { quietChat } from "./QuietChat";

// `$skill` mentions through the host's message gate and `commands.run` (docs/COMMANDS.md, "Skill mentions"): the registered skills a message names
// are appended as blocks, the hook records each, and nothing happens without `expandCommands`.

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

const skill = (root: string, name: string, body: string, front = ""): void => {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, "SKILL.md"), `---\nname: ${name}\ndescription: The ${name} skill\n${front}---\n${body}`);
};

async function open(seen: HookPayload[] = []): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-mentions-"));
  dirs.push(dir);
  const skills = join(dir, "skills");
  skill(skills, "alpha", "Do alpha first.");
  skill(skills, "beta", "Do beta second.");
  skill(skills, "hidden", "Only a person may call this.", "disable-model-invocation: true\n");
  skill(skills, "big", "z".repeat(SKILL_MENTION_LIMITS.chars * 2));
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "skills", module: "@agent-harness/plugin-skills/Directory", options: { directory: skills } },
      { id: "commands-turns", module: "@agent-harness/plugin-commands/Turns" },
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: new ScriptedGenerator(answer("done")), commit })),
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false },
    trace: { directory: join(dir, "trace"), flushSeconds: 0 },
    hooks: [{ id: "see", event: HookEvent.UserPromptExpansion, handler: (payload: HookPayload) => void seen.push(payload) }],
  } as never);
  hosts.push(host);
  await quietChat(host);
  return host;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a temp file the OS still holds
    }
  }
});

/** What the model is sent as the user's message of a turn: its stored text, once the turn has ended. */
async function sentText(host: IHost, sessionId: string, turnId: string): Promise<string> {
  const stop = Date.now() + 20_000;
  for (;;) {
    const got = await host.getTurn({ caller: ann, sessionId, turnId });
    if (!["pending", "running"].includes(got.turn.state)) {
      const message = got.messages.find((stored) => stored.message.role.value === "user")?.message;
      // the line typed for a prompt command is shown to the person, never sent: the model reads its expansion
      return (message?.content ?? []).flatMap((part) => (part.kind === "text" && part.source?.kind !== "command_line" ? [part.text] : [])).join("");
    }
    if (Date.now() > stop) {
      throw new Error("STALE: the turn did not end");
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The user message as stored: its text parts, with their source. */
async function storedParts(host: IHost, sessionId: string, turnId: string): Promise<{ text: string; source?: { kind: string; name: string } }[]> {
  await sentText(host, sessionId, turnId);
  const message = (await host.getTurn({ caller: ann, sessionId, turnId })).messages.find((stored) => stored.message.role.value === "user")?.message;
  return (message?.content ?? []).flatMap((part) => (part.kind === "text" ? [{ text: part.text, ...(part.source === undefined ? {} : { source: part.source }) }] : []));
}

const send = async (host: IHost, message: string, expandCommands: boolean | "unset" = true): Promise<string> => {
  const sessionId = (await host.createSession({ caller: ann })).session.id;
  const started = await host.startTurn({ caller: ann, sessionId, message, ...(expandCommands === "unset" ? {} : { expandCommands }) });
  return await sentText(host, sessionId, started.turn!.id);
};

type Reference = { kind: string; id: string };

/** A message sent with typed references: what the model is sent, what the host did not take, and the `skill.loaded` event of the turn. */
const sendWith = async (host: IHost, message: string, references: Reference[], expandCommands?: boolean) => {
  const sessionId = (await host.createSession({ caller: ann })).session.id;
  const started = await host.startTurn({ caller: ann, sessionId, message, references: references as never, ...(expandCommands === undefined ? {} : { expandCommands }) });
  const text = await sentText(host, sessionId, started.turn!.id);
  const loaded: Record<string, unknown>[] = [];
  for await (const line of host.streamTurnTrace({ caller: ann, sessionId, turnId: started.turn!.id, includeDeltas: false })) {
    if (line.e["kind"] === SessionEventKind.SkillLoaded) {
      loaded.push(line.e);
    }
  }
  return { text, ignored: started.ignoredReferences, loaded };
};

const block = (name: string, body: string): string => `\n\n[Skill: ${name}]\n${body}\n[/Skill]`;

describe("a message sent with expandCommands", () => {
  test.each<[name: string, message: string, expected: string]>([
    ["a mention keeps the text and appends the skill", "please $alpha", `please $alpha${block("alpha", "Do alpha first.")}`],
    ["two mentions, in order, each once", "$beta then $alpha and $beta", `$beta then $alpha and $beta${block("beta", "Do beta second.")}${block("alpha", "Do alpha first.")}`],
    ["a skill the model may not call is allowed by a person's mention", "use $hidden", `use $hidden${block("hidden", "Only a person may call this.")}`],
    ["a number, a word's end, the escape and an unknown name stay literal", "$5 a$alpha $$alpha $nope", "$5 a$alpha $$alpha $nope"],
  ])("%s", async (_name, message, expected) => {
    const host = await open();
    expect(await send(host, message)).toBe(expected);
  });

  test("the stored message stays as typed: each skill body is its own part with a typed source", async () => {
    const host = await open();
    const sessionId = (await host.createSession({ caller: ann })).session.id;
    const started = await host.startTurn({ caller: ann, sessionId, message: "$beta then $alpha", expandCommands: true });
    const parts = (await storedParts(host, sessionId, started.turn!.id)).filter((part) => !part.text.startsWith("<note "));
    expect(parts).toEqual([
      { text: "$beta then $alpha" },
      { text: block("beta", "Do beta second."), source: { kind: "skill", name: "beta" } },
      { text: block("alpha", "Do alpha first."), source: { kind: "skill", name: "alpha" } },
    ]);
  });

  test("a command line with a mention expands both: the command's text, then the skill's block", async () => {
    const host = await open();
    const text = await send(host, "/delegate fix it with $alpha");
    expect(text.startsWith("Delegate the following task")).toBe(true);
    expect(text).toContain("Task: fix it with $alpha");
    expect(text.endsWith(block("alpha", "Do alpha first."))).toBe(true);
  });

  test("a skill longer than the room is cut and the message says so", async () => {
    const host = await open();
    const text = await send(host, "$alpha $big");
    expect(text).toContain("[Skill mentions were limited (cut: big)]");
    expect(text.length).toBeLessThan(SKILL_MENTION_LIMITS.chars + 500);
  });

  test("each skill is recorded with the prompt-expansion hook as kind skill: its name and size, no argument names", async () => {
    const seen: HookPayload[] = [];
    const host = await open(seen);
    await send(host, "$alpha $beta $nope");
    await host.drain();
    const skills = seen.filter((payload) => (payload as { kind?: string }).kind === "skill");
    expect(skills).toMatchObject([
      { name: "alpha", kind: "skill", source: "skills", size: block("alpha", "Do alpha first.").length, argument_keys: [] },
      { name: "beta", kind: "skill", source: "skills", size: block("beta", "Do beta second.").length, argument_keys: [] },
    ]);
    expect(seen.filter((payload) => (payload as { kind?: string }).kind === "command")).toEqual([]);
  });
});

const skillRef = (id: string): Reference => ({ kind: ContextReferenceKind.Skill, id });
const alphaBlock = block("alpha", "Do alpha first.");
const betaBlock = block("beta", "Do beta second.");

describe("references merge with the text scan", () => {
  test.each<[name: string, message: string, references: Reference[], expand: boolean | undefined, text: string, loaded: string[], unresolved: string[]]>([
    ["typed only, no mention in the text, expandCommands off", "please go", [skillRef("alpha")], undefined, `please go${alphaBlock}`, ["alpha"], []],
    ["text only", "use $alpha", [], true, `use $alpha${alphaBlock}`, ["alpha"], []],
    ["typed and mentioned: once, then the next mention", "$alpha $beta", [skillRef("alpha")], true, `$alpha $beta${alphaBlock}${betaBlock}`, ["alpha", "beta"], []],
    ["an unknown typed skill: no block, listed as unresolved", "hi", [skillRef("nope"), skillRef("beta")], undefined, `hi${betaBlock}`, ["beta"], ["nope"]],
    ["a typed skill the person may not call is hidden from the model only", "hi", [skillRef("hidden")], undefined, `hi${block("hidden", "Only a person may call this.")}`, ["hidden"], []],
    ["a file reference is only recorded", "read it", [{ kind: ContextReferenceKind.File, id: "a b.txt" }], undefined, "read it", [], []],
  ])("%s", async (_name, message, references, expand, text, loaded, unresolved) => {
    const host = await open();
    const out = await sendWith(host, message, references, expand);
    expect(out.text).toBe(text);
    expect(out.ignored).toEqual([]);
    const event = out.loaded[0];
    expect(event?.["skills"] ?? []).toEqual(loaded.map((name) => ({ name, size: expect.any(Number) })));
    expect(event?.["unresolved"] ?? []).toEqual(unresolved);
    expect(out.loaded.length).toBe(loaded.length + unresolved.length > 0 ? 1 : 0);
  });

  test("a kind the host does not know is reported and the turn runs", async () => {
    const host = await open();
    const out = await sendWith(host, "hi", [{ kind: "mystery", id: "x" }, skillRef("alpha")]);
    expect(out.ignored).toEqual([{ kind: "mystery", id: "x" }]);
    expect(out.text).toBe(`hi${alphaBlock}`);
  });
});

describe("without expandCommands", () => {
  test.each([
    ["not set", "unset" as const],
    ["false", false],
  ])("a mention is only text when it is %s", async (_name, flag) => {
    const seen: HookPayload[] = [];
    const host = await open(seen);
    expect(await send(host, "please $alpha", flag)).toBe("please $alpha");
    await host.drain();
    expect(seen).toEqual([]);
  });
});

describe("commands.run", () => {
  test("a prompt command's arguments are read for mentions; its own template never is", async () => {
    const host = await open();
    const sessionId = (await host.createSession({ caller: ann })).session.id;
    const out = await host.runCommand({ caller: ann, sessionId, command: "delegate", arguments: "ship it with $beta" });
    const text = await sentText(host, sessionId, out.kind === "prompt" ? out.sent.turn!.id : "");
    expect(text.endsWith(block("beta", "Do beta second."))).toBe(true);
    expect(text.match(/\[Skill: /g)).toHaveLength(1);
  });
});

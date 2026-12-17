import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { quietChat } from "./QuietChat";

// Skills a person invokes (docs/specs/SKILLS_AND_MARKETPLACE_PLAN.md, S2): `$name text` and `/name text` give the skill its arguments, and
// `user-invocable: false` keeps a skill from both.

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];
let skillsRoot = "";

const skill = (name: string, body: string, front = ""): void => {
  mkdirSync(join(skillsRoot, name), { recursive: true });
  writeFileSync(join(skillsRoot, name, "SKILL.md"), `---\nname: ${name}\ndescription: The ${name} skill\n${front}---\n${body}`);
};

async function open(): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-invoke-"));
  dirs.push(dir);
  skillsRoot = join(dir, "skills");
  skill("echo", "Got: $ARGUMENTS / first=$0");
  skill("plain", "Just do it.");
  skill("where", "Folder: ${CLAUDE_SKILL_DIR} Session: ${CLAUDE_SESSION_ID}");
  skill("quiet", "Model only.", "user-invocable: false\n");
  skill("fan", "Review $ARGUMENTS", "context: fork\nagent: reviewer\n");
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "skills", module: "@agent-harness/plugin-skills/Directory", options: { directory: skillsRoot } },
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: new ScriptedGenerator(answer("done")), commit })),
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false },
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

const send = async (host: IHost, message: string): Promise<{ text: string; sessionId: string }> => {
  const sessionId = (await host.createSession({ caller: ann })).session.id;
  const started = await host.startTurn({ caller: ann, sessionId, message, expandCommands: true });
  return { text: await sentText(host, sessionId, started.turn!.id), sessionId };
};

const block = (name: string, body: string): string => `\n\n[Skill: ${name}]\n${body}\n[/Skill]`;

describe("a skill's arguments", () => {
  test.each<[how: string, message: string, expected: string]>([
    ["a mention takes the text after it", "$echo hello world", `$echo hello world${block("echo", "Got: hello world / first=hello")}`],
    ["a mention's text stops at the next mention", "$echo one $plain", `$echo one $plain${block("echo", "Got: one / first=one")}${block("plain", "Just do it.")}`],
    ["a slash command takes them as the whole text", "/echo hello world", "Got: hello world / first=hello"],
    ["a slash command appends arguments no placeholder took", "/plain now", "Just do it.\n\nARGUMENTS: now"],
    ["a slash command with no arguments is the body", "/plain", "Just do it."],
    ["a forked skill is sent as a task for the delegate tool", "/fan the diff", 'Delegate the following task to the sub-agent "reviewer" (use its delegate tool), then report what it found.\n\nTask (the skill fan):\nReview the diff'],
  ])("%s", async (_how, message, expected) => {
    const host = await open();
    expect((await send(host, message)).text).toBe(expected);
  });

  test("the folder and the session are filled in", async () => {
    const host = await open();
    const { text, sessionId } = await send(host, "/where");
    expect(text).toBe(`Folder: ${join(skillsRoot, "where")} Session: ${sessionId}`);
  });
});

describe("the trace", () => {
  test("a mention records the skill with the hash of its text as the version", async () => {
    const host = await open();
    const records: { kind: string; id: string; version?: string }[] = [];
    (host.kernel.root as unknown as { on(name: string, listener: (record: (typeof records)[number]) => void): void }).on("provenance/recorded", (record) => void records.push(record));
    await send(host, "use $echo now");
    const mine = records.filter((record) => record.kind === "skill");
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id: "echo" });
    expect(mine[0]?.version).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe("user-invocable: false", () => {
  test.each([
    ["a mention stays literal", "use $quiet", "use $quiet"],
    ["a slash command is no command, the message goes as typed", "/quiet now", "/quiet now"],
  ])("%s", async (_how, message, expected) => {
    const host = await open();
    expect((await send(host, message)).text).toBe(expected);
  });

  test("the commands list has the invocable skills and not that one", async () => {
    const host = await open();
    const names = (await host.listCommands({ caller: ann })).items.map((item) => item.name);
    expect(names).toEqual(expect.arrayContaining(["echo", "plain", "where"]));
    expect(names).not.toContain("quiet");
  });
});

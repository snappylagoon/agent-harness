import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createClient } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";
import { ContextReferenceKind } from "@agent-harness/core/ContextReferenceKind";

// The skill part of a user message through the real API program, over HTTP, read back with the real client: `sessions.transcript` and
// `turns.get` keep the `source` of the appended text part (it was dropped by the wire schema, so the app showed the skill body as typed).

const ROOT = join(import.meta.dir, "..", "..");
const BIN = join(dirname(Bun.resolveSync("@agent-harness/api", ROOT)), "bin.ts");
const TOKEN = "agha_launch_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
const children: ReturnType<typeof Bun.spawn>[] = [];
const dirs: string[] = [];

function pluginsFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "api-skill-source-"));
  dirs.push(dir);
  const slash = dir.replaceAll("\\", "/");
  for (const name of ["alpha", "beta"]) {
    mkdirSync(join(dir, "skills", name), { recursive: true });
    writeFileSync(join(dir, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: The ${name} skill\n---\nDo ${name} first.`);
  }
  writeFileSync(
    join(dir, "plugins.yaml"),
    `plugins:
  - { id: clock, module: "@agent-harness/plugin-clock/System" }
  - { id: storage, module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql:${slash}/api.db" } }
  - { id: models, module: "@agent-harness/plugin-models/Inline" }
  - { id: fake, module: "@agent-harness/plugin-providers/Fake", options: { replies: ["done"], cycle: true } }
  - { id: own, module: "@agent-harness/plugin-harnesses/AgentHarness" }
  - { id: router, module: "@agent-harness/plugin-harnesses/Router" }
  - { id: skills, module: "@agent-harness/plugin-skills/Directory", options: { directory: "${slash}/skills" } }
  - { id: commands-turns, module: "@agent-harness/plugin-commands/Turns" }
`,
  );
  return join(dir, "plugins.yaml");
}

async function launch(): Promise<AgentClient> {
  const proc = Bun.spawn([process.execPath, BIN, "--plugins", pluginsFile(), "--agent-model", "fake:scripted"], { cwd: ROOT, env: { ...process.env, AGENT_HARNESS_LAUNCH_TOKEN: TOKEN }, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  children.push(proc);
  const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
  const until = Date.now() + 45_000;
  let text = "";
  while (!text.includes("\n")) {
    if (Date.now() > until) {
      throw new Error("STALE: the server printed no listening line");
    }
    const { done, value } = await reader.read();
    if (done) {
      throw new Error(`the server exited before it listened: ${text}`);
    }
    text += new TextDecoder().decode(value);
  }
  return createClient({ baseUrl: (JSON.parse(text.split("\n")[0]!) as { url: string }).url, token: TOKEN });
}

afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill();
  }
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // held by the OS for a moment: a temp folder
    }
  }
}, 30_000);

type Part = { readonly kind: string; readonly text?: string; readonly source?: unknown };

/** The parts of the user message of a finished turn, read back over HTTP by `sessions.transcript` and by `turns.get`. */
async function userParts(client: AgentClient, message: string, options: { expandCommands: boolean; references?: { kind: ContextReferenceKind; id: string }[] }): Promise<[Part[], Part[]]> {
  const sessionId = (await client.sessions.create({ sessionType: "chat" })).session.id;
  const started = await client.turns.start({ sessionId, message, expandCommands: options.expandCommands, ...(options.references === undefined ? {} : { references: options.references }) });
  const turnId = started.turn!.id;
  const stop = Date.now() + 30_000;
  for (;;) {
    const got = await client.turns.get({ sessionId, turnId });
    if (!["pending", "running"].includes(got.turn.state)) {
      break;
    }
    if (Date.now() > stop) {
      throw new Error("STALE: the turn did not end");
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const byGet = (await client.turns.get({ sessionId, turnId })).messages.find((one) => one.message.role === "user")!.message.content as Part[];
  const page = await client.sessions.transcript({ sessionId });
  const byTranscript = page.items[0]!.messages.find((one) => one.message.role === "user")!.message.content as Part[];
  return [byTranscript, byGet];
}

const skillPart = (name: string) => ({ kind: "text", text: `\n\n[Skill: ${name}]\nDo ${name} first.\n[/Skill]`, source: { kind: ContextReferenceKind.Skill, name } });

describe("a message with a skill, read back over HTTP", () => {
  test.each<[name: string, message: string, options: { expandCommands: boolean; references?: { kind: ContextReferenceKind; id: string }[] }, skills: string[]]>([
    ["a $mention", "go with $alpha", { expandCommands: true }, ["alpha"]],
    ["two $mentions", "go with $beta and $alpha", { expandCommands: true }, ["beta", "alpha"]],
    ["a reference pill and no mention", "go please", { expandCommands: false, references: [{ kind: ContextReferenceKind.Skill, id: "alpha" }] }, ["alpha"]],
    ["no skill", "go please", { expandCommands: true }, []],
  ])("%s keeps the source", async (_name, message, options, skills) => {
    const client = await launch();
    const [byTranscript, byGet] = await userParts(client, message, options);
    for (const parts of [byTranscript, byGet]) {
      expect(parts.filter((part) => part.source !== undefined)).toEqual(skills.map(skillPart));
      expect(parts.filter((part) => part.source === undefined && !part.text?.startsWith("<note ")).map((part) => part.text)).toEqual([message]);
    }
  }, 60_000);
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createClient } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";

// The real API program on a temp data dir with a scripted fake model, over HTTP, read with the real client: what the wire tests of the `source`
// of a text part (a skill body, a command's two parts) share.

const ROOT = join(import.meta.dir, "..", "..");
const BIN = join(dirname(Bun.resolveSync("@agent-harness/api", ROOT)), "bin.ts");
const TOKEN = "agha_launch_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
const children: ReturnType<typeof Bun.spawn>[] = [];
const dirs: string[] = [];

/** Write `plugins.yaml` (storage, models, the fake model, the harness) plus `extra(dir)` plugin lines; the files the lines need are made by `extra`. */
function pluginsFile(extra: (dir: string, slash: string) => string): string {
  const dir = mkdtempSync(join(tmpdir(), "api-source-"));
  dirs.push(dir);
  const slash = dir.replaceAll("\\", "/");
  writeFileSync(
    join(dir, "plugins.yaml"),
    `plugins:
  - { id: clock, module: "@agent-harness/plugin-clock/System" }
  - { id: storage, module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql:${slash}/api.db" } }
  - { id: models, module: "@agent-harness/plugin-models/Inline" }
  - { id: fake, module: "@agent-harness/plugin-providers/Fake", options: { replies: ["done"], cycle: true } }
  - { id: own, module: "@agent-harness/plugin-harnesses/AgentHarness" }
  - { id: router, module: "@agent-harness/plugin-harnesses/Router" }
${extra(dir, slash)}`,
  );
  return join(dir, "plugins.yaml");
}

export async function launchApi(extra: (dir: string, slash: string) => string): Promise<AgentClient> {
  const proc = Bun.spawn([process.execPath, BIN, "--plugins", pluginsFile(extra), "--agent-model", "fake:scripted"], { cwd: ROOT, env: { ...process.env, AGENT_HARNESS_LAUNCH_TOKEN: TOKEN }, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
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

/** Stop what `launchApi` started and delete its temp folders (an `afterEach`). */
export function stopApi(): void {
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
}

export type Part = { readonly kind: string; readonly text?: string; readonly source?: unknown };

/** A turn started with `message` on a new session, run to its end: the session, the turn, and the parts of its user message read back over HTTP by `turns.get` and by `sessions.transcript`. */
export async function sendAndRead(
  client: AgentClient,
  message: string,
  options: { readonly expandCommands: boolean; readonly references?: { kind: "skill" | "file" | "folder" | "image"; id: string }[] },
): Promise<{ readonly sessionId: string; readonly parts: [byTranscript: Part[], byGet: Part[]] }> {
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
  return { sessionId, parts: [byTranscript, byGet] };
}

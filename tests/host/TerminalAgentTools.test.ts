import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TERMINAL_TOOLS } from "@agent-harness/agent/tools/BuiltinNames";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { AiCaller } from "@agent-harness/core/Caller";
import { TerminalOpener } from "@agent-harness/core/Terminals";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { FakePtyDriver } from "@agent-harness/host/terminals/FakePtyDriver";
import { OwnerOnly } from "@agent-harness/sessions/Access";

// The terminal tools in the real host (fake pty): the tools-builtin plugin gets the host's port, the terminal is the agent's with a scrubbed
// environment, and the end of the session closes it.

const ann = AiCallerSchema.parse({ kind: "user", id: "ann" }) as AiCaller;
const dirs: string[] = [];
const hosts: IHost[] = [];

class Operators extends OwnerOnly {
  override canConfigureTypes(caller: AiCaller): boolean {
    return caller.id === "ann";
  }
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file
    }
  }
});

test("an agent opens a terminal, types, waits and reads it back; the session's end closes it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "host-tt-"));
  dirs.push(dir);
  const driver = new FakePtyDriver();
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { tools: [...TERMINAL_TOOLS] } },
    ] as never,
    agent: { model: "fake:scripted" },
    embedding: "none",
    access: new Operators(),
    workspaces: join(dir, "ws"),
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
    terminals: { enabled: true, driver, registry: { coalesceMs: 1, env: () => ({ PATH: "/bin", OPENAI_API_KEY: "k" }) }, probe: { platform: "linux", env: { SHELL: "/bin/bash" }, which: () => null, exists: (path: string) => path === "/bin/bash", wslDistros: () => [] } },
  });
  hosts.push(host);
  const sessionId = (await host.createSession({ caller: ann })).session.id;
  const extras = { conversationId: sessionId.replaceAll("-", ""), caller: ann };
  const tool = async (name: string, input: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const entry = host.kernel.root.tools.get(name);
    return JSON.parse((await entry!.handler(input, { signal: new AbortController().signal, extras } as never)) as string) as Record<string, unknown>;
  };

  const opened = await tool("terminal_open", { title: "t" });
  const id = opened["id"] as string;
  expect(opened).toMatchObject({ title: "t", status: "running" });
  expect(host.getTerminal({ caller: ann, id })).toMatchObject({ opener: TerminalOpener.Agent, ownerSessionId: sessionId });
  expect(driver.spawned[0]!.spec.env).not.toHaveProperty("OPENAI_API_KEY");

  await tool("terminal_send", { id, text: "echo hi", enter: true });
  expect(driver.spawned[0]!.typed).toBe("echo hi\r");
  driver.spawned[0]!.emit("hi\r\n");
  expect(await tool("terminal_wait", { id, until: "text", text: "hi", timeout_seconds: 2 })).toMatchObject({ reason: "text" });
  expect(await tool("terminal_read", { id })).toMatchObject({ lines: ["hi"], next_line: 1 });

  // terminal_run: the bash of an agent terminal is started with marks; the command's end mark answers it
  const pty = driver.spawned[0]!;
  expect(pty.spec.env).toHaveProperty("PROMPT_COMMAND");
  pty.emit("\x1b]633;A\x07$ ");
  setTimeout(() => pty.emit("\x1b]633;C\x07hi\r\n\x1b]633;D;7\x07\x1b]633;A\x07$ "), 20);
  expect(await tool("terminal_run", { id, command: "echo hi", timeout_seconds: 2 })).toMatchObject({ reason: "finished", exit_code: 7, output: "hi", marks: true });

  await host.deleteSession({ caller: ann, sessionId });
  expect(host.listTerminals({ caller: ann })).toEqual([]);
});

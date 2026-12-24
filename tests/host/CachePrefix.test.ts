import { FolderScope } from "@agent-harness/core";
import { WorkspaceAccess } from "@agent-harness/agent";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FILES } from "../support/FileTools";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import type { FakeBinding } from "@agent-harness/plugin-providers/Fake";
import { quietChat } from "./QuietChat";


const caller = AiCallerSchema.parse({ id: "quiet-chat" });
const dirs: string[] = [];
const hosts: IHost[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

test("turn N+1 starts with turn N's request and its answer, though a folder was given to the chat in between", async () => {
  const dir = mkdtempSync(join(tmpdir(), "host-cache-prefix-"));
  dirs.push(dir);
  const given = join(dir, "given");
  mkdirSync(given);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["first answer", "second answer"], cycle: false } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { tools: [...FILES] } },
    ] as never,
    workspaces: join(dir, "workspaces"),
    workspaceFolders: join(dir, "state", "workspace-folders.json"),
    projects: join(dir, "projects"),
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await quietChat(host);

  const { session } = await host.createSession({ caller });
  await host.generate({ caller, sessionId: session.id, message: "one" });
  await host.addSessionFolder({ caller, sessionId: session.id, scope: FolderScope.Chat, path: given, access: WorkspaceAccess.Ask });
  await host.generate({ caller, sessionId: session.id, message: "two" });

  const binding = host.kernel.root.providers.require("fake").factory() as unknown as FakeBinding;
  const sent: ChatRequest[] = [...binding.requests];
  expect(sent).toHaveLength(2);
  const [first, second] = sent as [ChatRequest, ChatRequest];
  const json = (value: unknown) => JSON.stringify(value);

  expect(json(second.messages[0])).toBe(json(first.messages[0]));
  expect(json(second.tools)).toBe(json(first.tools));
  expect(json(second.messages.slice(0, first.messages.length))).toBe(json(first.messages));
  expect(second.messages).toHaveLength(first.messages.length + 2);
  expect(JSON.stringify(second.messages.at(-1))).toContain(JSON.stringify(JSON.stringify(given).slice(1, -1)).slice(1, -1));
  expect(JSON.stringify(first.messages.slice(1))).not.toContain("folders_rule");
});

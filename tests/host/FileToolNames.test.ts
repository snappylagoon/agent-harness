import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BuiltinTool } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { ATTACHMENT_LIST, ATTACHMENT_READ } from "@agent-harness/sessions/FileTools";
import { quietChat } from "./QuietChat";

// The attachment tools (plugin `tools-files`) and the working-folder file tools mount in one host: each id exists once.

const dirs: string[] = [];
const hosts: IHost[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds
    }
  }
});

test("attachment_list, attachment_read, file_read and file_write are each registered once, and file_list is not", async () => {
  const dir = mkdtempSync(join(tmpdir(), "host-file-names-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { root: dir, tools: [BuiltinTool.FileRead, BuiltinTool.FileWrite] } },
      { id: "file-tools", module: "@agent-harness/plugin-tools/Files" },
    ] as never,
    polling: { heartbeatSeconds: 5 },
    loops: { recovery: false },
  } as never);
  hosts.push(host);
  await quietChat(host);
  const names = (await host.listTools({ caller: AiCallerSchema.parse({ id: "ann" }) })).items.map((tool) => tool.name);
  const count = (name: string) => names.filter((one) => one === name).length;
  expect([ATTACHMENT_LIST, ATTACHMENT_READ, BuiltinTool.FileRead, BuiltinTool.FileWrite].map(count)).toEqual([1, 1, 1, 1]);
  expect(count("file_list")).toBe(0);
});
